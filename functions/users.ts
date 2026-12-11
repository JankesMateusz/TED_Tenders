import { UserRecord, getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { CallableRequest, HttpsError, onCall } from 'firebase-functions/v2/https';
import { REGION, Role, requireAdmin } from './access';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const findOrCreateUser = async (email: string): Promise<{ user: UserRecord; isNew: boolean }> => {
  try {
    return { user: await getAuth().getUserByEmail(email), isNew: false };
  } catch (error: any) {
    if (error?.code !== 'auth/user-not-found') {
      throw error;
    }
    return { user: await getAuth().createUser({ email }), isNew: true };
  }
};

export type ActivationStatus = 'invited' | 'password-set' | 'active';

export interface UserStatus {
  uid: string;
  email: string;
  role: Role;
  status: ActivationStatus;
  disabled: boolean;
  createdAt: string | null;
  lastSignInAt: string | null;
}

const toStatus = (user: UserRecord): UserStatus | null => {
  const role = user.customClaims?.role as Role | undefined;
  if (!role || !user.email) {
    return null;
  }
  const hasPassword = Boolean(user.passwordHash) || user.providerData.some((p) => p.providerId === 'password');
  // Konto bez logowania może mieć lastSignInTime równe czasowi utworzenia (tak robi emulator),
  // więc za faktyczne logowanie uznajemy tylko czas różny od utworzenia.
  const { lastSignInTime, creationTime } = user.metadata;
  const lastSignIn = lastSignInTime && lastSignInTime !== creationTime ? lastSignInTime : null;
  const status: ActivationStatus = lastSignIn ? 'active' : hasPassword ? 'password-set' : 'invited';
  return {
    uid: user.uid,
    email: user.email,
    role,
    status,
    disabled: user.disabled,
    createdAt: user.metadata.creationTime || null,
    lastSignInAt: lastSignIn,
  };
};

/** Lista użytkowników z rolą wraz ze statusem aktywacji konta (tylko dla admina). */
export const listUsersStatus = onCall({ region: REGION }, async (request) => {
  requireAdmin(request);

  const users: UserStatus[] = [];
  let pageToken: string | undefined;
  do {
    const page = await getAuth().listUsers(1000, pageToken);
    for (const user of page.users) {
      const entry = toStatus(user);
      if (entry) {
        users.push(entry);
      }
    }
    pageToken = page.pageToken;
  } while (pageToken);

  users.sort((a, b) => a.email.localeCompare(b.email));
  return { users };
});

/**
 * Zaprasza użytkownika: zakłada konto (jeśli go nie ma), nadaje rolę `member`
 * (istniejącej roli nie zmienia) i zwraca link do ustawienia hasła.
 * Link przekazuje się osobie ręcznie. Ponowne wywołanie dla tego samego adresu
 * generuje nowy link (np. gdy poprzedni wygasł).
 */
export const inviteUser = onCall({ region: REGION }, async (request) => {
  const adminUid = requireAdmin(request);

  const rawEmail = request.data?.email;
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  if (!EMAIL_PATTERN.test(email)) {
    throw new HttpsError('invalid-argument', 'Nieprawidłowy adres email.');
  }

  const { user, isNew } = await findOrCreateUser(email);
  if (user.disabled) {
    throw new HttpsError('failed-precondition', 'To konto jest wyłączone. Najpierw je włącz.');
  }

  const currentRole = user.customClaims?.role as Role | undefined;
  const role: Role = currentRole ?? 'member';
  if (!currentRole) {
    await getAuth().setCustomUserClaims(user.uid, { role });
  }

  const profile: Record<string, unknown> = { email, role };
  if (isNew) {
    profile.createdAt = FieldValue.serverTimestamp();
    profile.invitedBy = adminUid;
  }
  await getFirestore().doc(`users/${user.uid}`).set(profile, { merge: true });

  const link = await getAuth().generatePasswordResetLink(email);
  return { email, role, link };
});

/**
 * Wspólne warunki zmian w cudzym koncie. Token zachowuje starą rolę do godziny, więc uprawnienia wykonującego
 * sprawdzamy w Auth. Własnego konta nie można zmienić, dzięki czemu zawsze zostaje co najmniej jeden administrator.
 */
const requireManagedUser = async (request: CallableRequest): Promise<UserRecord> => {
  const adminUid = requireAdmin(request);
  const caller = await getAuth().getUser(adminUid);
  if (caller.disabled || caller.customClaims?.role !== 'admin') {
    throw new HttpsError('permission-denied', 'Ta operacja wymaga uprawnień administratora.');
  }

  const uid = request.data?.uid;
  if (typeof uid !== 'string' || !uid) {
    throw new HttpsError('invalid-argument', 'Brak identyfikatora użytkownika.');
  }
  if (uid === adminUid) {
    throw new HttpsError('failed-precondition', 'Nie można zmienić własnego konta.');
  }

  let target: UserRecord;
  try {
    target = await getAuth().getUser(uid);
  } catch (error: any) {
    if (error?.code === 'auth/user-not-found') {
      throw new HttpsError('not-found', 'Nie ma takiego użytkownika.');
    }
    throw error;
  }
  if (!target.customClaims?.role) {
    throw new HttpsError('failed-precondition', 'To konto nie należy do zespołu.');
  }
  return target;
};

/** Nadaje lub odbiera rolę administratora (tylko dla admina). */
export const setUserRole = onCall({ region: REGION }, async (request) => {
  const target = await requireManagedUser(request);
  const role = request.data?.role;
  if (role !== 'admin' && role !== 'member') {
    throw new HttpsError('invalid-argument', 'Nieznana rola.');
  }

  await getAuth().setCustomUserClaims(target.uid, { ...target.customClaims, role });
  // Unieważnia sesję, żeby stara rola nie była odnawiana
  await getAuth().revokeRefreshTokens(target.uid);
  await getFirestore().doc(`users/${target.uid}`).set({ role }, { merge: true });
  return { uid: target.uid, role };
});

/** Wyłącza lub przywraca konto (tylko dla admina). Wyłączone konto nie może się zalogować. */
export const setUserDisabled = onCall({ region: REGION }, async (request) => {
  const target = await requireManagedUser(request);
  const disabled = request.data?.disabled;
  if (typeof disabled !== 'boolean') {
    throw new HttpsError('invalid-argument', 'Brak informacji, czy konto wyłączyć.');
  }

  await getAuth().updateUser(target.uid, { disabled });
  if (disabled) {
    await getAuth().revokeRefreshTokens(target.uid);
  }
  return { uid: target.uid, disabled };
});
