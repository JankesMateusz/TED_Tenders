// Test integracyjny funkcji inviteUser na emulatorach. Uruchamiany przez: npm run test:functions
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { initializeApp } from 'firebase/app';
import {
    connectAuthEmulator,
    createUserWithEmailAndPassword,
    getAuth,
    signInWithEmailAndPassword,
    signOut
} from 'firebase/auth';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';

const PROJECT_ID = 'demo-tenders';
const ADMIN = { email: 'admin@example.com', password: 'secret123' };

const app = initializeApp({ apiKey: 'fake-key', projectId: PROJECT_ID, authDomain: `${PROJECT_ID}.firebaseapp.com` });
const auth = getAuth(app);
connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
const functions = getFunctions(app, 'europe-central2');
connectFunctionsEmulator(functions, '127.0.0.1', 5001);
const inviteUser = httpsCallable(functions, 'inviteUser');
const listUsersStatus = httpsCallable(functions, 'listUsersStatus');

const expectCode = async (promise, code) => {
    await assert.rejects(promise, (error) => {
        assert.equal(error.code, `functions/${code}`);
        return true;
    });
};

before(() => {
    // Zmienne emulatorów ustawia firebase emulators:exec
    execFileSync('node', ['functions/scripts/setAdmin.js', PROJECT_ID, ADMIN.email, ADMIN.password], {
        stdio: 'inherit'
    });
});

describe('inviteUser', () => {
    it('odrzuca niezalogowanego', async () => {
        await signOut(auth);
        await expectCode(inviteUser({ email: 'x@example.com' }), 'unauthenticated');
    });

    it('odrzuca zalogowanego bez roli admina', async () => {
        await createUserWithEmailAndPassword(auth, 'plain@example.com', 'secret123');
        await expectCode(inviteUser({ email: 'x@example.com' }), 'permission-denied');
    });

    it('admin zaprasza nową osobę i dostaje link', async () => {
        await signInWithEmailAndPassword(auth, ADMIN.email, ADMIN.password);
        await auth.currentUser.getIdToken(true);

        const { data } = await inviteUser({ email: '  New.Person@Example.com ' });
        assert.equal(data.email, 'new.person@example.com');
        assert.equal(data.role, 'member');
        assert.match(data.link, /^https?:\/\//);
    });

    it('ponowne zaproszenie daje nowy link i nie zmienia roli', async () => {
        const { data } = await inviteUser({ email: 'new.person@example.com' });
        assert.equal(data.role, 'member');
        assert.match(data.link, /^https?:\/\//);
    });

    it('zaproszenie admina nie obniża jego roli', async () => {
        const { data } = await inviteUser({ email: ADMIN.email });
        assert.equal(data.role, 'admin');
    });

    it('odrzuca nieprawidłowy adres email', async () => {
        await expectCode(inviteUser({ email: 'to-nie-jest-email' }), 'invalid-argument');
        await expectCode(inviteUser({}), 'invalid-argument');
    });
});

describe('listUsersStatus', () => {
    it('odrzuca zalogowanego bez roli admina', async () => {
        await signOut(auth);
        await signInWithEmailAndPassword(auth, 'plain@example.com', 'secret123');
        await auth.currentUser.getIdToken(true);
        await expectCode(listUsersStatus(), 'permission-denied');
    });

    it('admin widzi statusy aktywacji tylko użytkowników z rolą', async () => {
        await signOut(auth);
        await signInWithEmailAndPassword(auth, ADMIN.email, ADMIN.password);
        await auth.currentUser.getIdToken(true);

        const { data } = await listUsersStatus();
        const byEmail = Object.fromEntries(data.users.map((u) => [u.email, u]));
        assert.equal(byEmail['plain@example.com'], undefined);
        assert.equal(byEmail['new.person@example.com'].status, 'invited');
        assert.equal(byEmail['new.person@example.com'].lastSignInAt, null);
        assert.equal(byEmail[ADMIN.email].status, 'active');
    });
});

describe('zarządzanie kontami', () => {
    const setUserRole = httpsCallable(functions, 'setUserRole');
    const setUserDisabled = httpsCallable(functions, 'setUserDisabled');
    const signInAs = async (email) => {
        await signOut(auth);
        await signInWithEmailAndPassword(auth, email, 'secret123');
        await auth.currentUser.getIdToken(true);
    };
    const find = async (email) => (await listUsersStatus()).data.users.find((u) => u.email === email);

    it('odrzuca zalogowanego bez roli admina', async () => {
        await signInAs('plain@example.com');
        await expectCode(setUserRole({ uid: 'x', role: 'admin' }), 'permission-denied');
        await expectCode(setUserDisabled({ uid: 'x', disabled: true }), 'permission-denied');
    });

    it('admin nie zmienia własnego konta ani kont spoza zespołu', async () => {
        await signInAs('plain@example.com');
        const plainUid = auth.currentUser.uid;
        await signInAs(ADMIN.email);
        const ownUid = auth.currentUser.uid;
        await expectCode(setUserRole({ uid: ownUid, role: 'member' }), 'failed-precondition');
        await expectCode(setUserDisabled({ uid: ownUid, disabled: true }), 'failed-precondition');
        await expectCode(setUserDisabled({ uid: plainUid, disabled: true }), 'failed-precondition');
        await expectCode(setUserRole({ uid: 'brak-takiego', role: 'admin' }), 'not-found');
    });

    it('admin nadaje i odbiera rolę administratora', async () => {
        await signInAs(ADMIN.email);
        const { uid } = await find('new.person@example.com');
        await setUserRole({ uid, role: 'admin' });
        assert.equal((await find('new.person@example.com')).role, 'admin');
        await setUserRole({ uid, role: 'member' });
        assert.equal((await find('new.person@example.com')).role, 'member');
        await expectCode(setUserRole({ uid, role: 'owner' }), 'invalid-argument');
    });

    it('wyłączone konto nie dostaje linku, a po włączeniu znów można je zaprosić', async () => {
        await signInAs(ADMIN.email);
        const { uid } = await find('new.person@example.com');
        await setUserDisabled({ uid, disabled: true });
        assert.equal((await find('new.person@example.com')).disabled, true);
        await expectCode(inviteUser({ email: 'new.person@example.com' }), 'failed-precondition');
        await setUserDisabled({ uid, disabled: false });
        assert.equal((await find('new.person@example.com')).disabled, false);
        await inviteUser({ email: 'new.person@example.com' });
    });
});
