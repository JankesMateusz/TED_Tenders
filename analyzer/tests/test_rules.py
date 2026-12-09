import pytest

from tender_explorer.rules import ODPUSCIC, SPRAWDZ, WPISAC, decide, largest_format


def item(cat, qty, part="1", formats=None, spec="s", conf="WYSOKA", bundled=False, name="x"):
    return {"category": cat, "name": name, "quantity": qty, "part": part, "spec_summary": spec,
            "print_formats_mentioned": formats or [], "confidence": conf, "bundled_with_other_item": bundled,
            "quote": ""}


def run(*items):
    return decide({"items": list(items)})


def test_largest_format_rules():
    assert largest_format([]) == "A4"
    assert largest_format(["A4"]) == "A4"
    assert largest_format(["A4", "A3"]) == "A3+"
    assert largest_format(["A5", "A6"]) == "A4"
    assert largest_format(["wielkoformatowy"]) == "A3+"


@pytest.mark.parametrize("formats", [["A3/A4"], ["format A3"], ["SRA3"], ["A3+"], ["A4, A3"], ["A2"]])
def test_largest_format_compound_values(formats):
    # Przypadki z audytu (P0-5): błędne A4 podnosiłoby próg z 1 do 10 szt.
    assert largest_format(formats) == "A3+"


@pytest.mark.parametrize("formats", [["A4"], ["format A4"], ["A5/A4"], [""]])
def test_largest_format_stays_a4(formats):
    assert largest_format(formats) == "A4"


def test_single_server_qualifies():
    assert run(item("SERWER", 1)).verdict == WPISAC


def test_nine_laptops_rejected_ten_accepted():
    assert run(item("LAPTOP", 9)).verdict == ODPUSCIC
    assert run(item("LAPTOP", 10)).verdict == WPISAC


def test_a3_printer_one_piece_but_a4_needs_ten():
    assert run(item("DRUKARKA", 1, formats=["A4", "A3"])).verdict == WPISAC
    assert run(item("DRUKARKA", 1, formats=["A4"])).verdict == ODPUSCIC
    assert run(item("DRUKARKA", 1)).verdict == ODPUSCIC  # brak informacji o formacie = A4


def test_copier_and_mfp_are_one_group():
    r = run(item("MFP", 6, formats=["A4"]), item("KOPIARKA", 4, formats=["A4"]))
    assert r.verdict == WPISAC


def test_identical_specs_across_parts_are_summed():
    r = run(*[item("LAPTOP", 1, part=str(i), spec="i5 16gb") for i in range(10)])
    assert r.verdict == WPISAC


def test_different_specs_below_threshold_go_to_check():
    r = run(item("LAPTOP", 6, spec="a"), item("LAPTOP", 6, spec="b"))
    assert r.verdict == SPRAWDZ


def test_bundled_software_not_counted():
    r = run(item("OPROGRAMOWANIE_BIUROWE", 12, bundled=True))
    assert r.verdict == ODPUSCIC


def test_unknown_quantity_for_relevant_item_is_check():
    assert run(item("LAPTOP", None)).verdict == SPRAWDZ


def test_low_confidence_qualifying_item_is_check_not_register():
    assert run(item("MONITOR", 20, conf="NISKA")).verdict == SPRAWDZ


def test_irrelevant_only_is_rejected():
    assert run(item("INNE", 500)).verdict == ODPUSCIC


def service(inspections=True, maintenance=True, repairs=True, consumables=True, complete=False, present=True):
    return {"present": present, "described_as_complete": complete, "inspections": inspections,
            "maintenance": maintenance, "repairs": repairs, "consumables": consumables, "quote": ""}


def run_with_service(ps, *items):
    return decide({"items": list(items), "print_service": ps})


def test_complete_print_service_beats_device_threshold():
    r = run_with_service(service(), item("MFP", 1, formats=["A4"]))
    assert r.verdict == WPISAC


def test_complete_print_service_alone_qualifies():
    assert run_with_service(service()).verdict == WPISAC


def test_complete_print_service_item_category_is_not_counted_twice():
    r = run_with_service(service(), item("USLUGA_SERWISOWA_DRUKU", 1))
    assert r.verdict == WPISAC and len(r.qualifying) == 1


def test_service_described_as_complete_without_elements_is_check():
    r = run_with_service(service(False, False, False, False, complete=True), item("MFP", 1, formats=["A4"]))
    assert r.verdict == SPRAWDZ
    assert "kompletny" in r.reasons[0]


def test_partial_service_is_check():
    r = run_with_service(service(repairs=False, consumables=False), item("MFP", 2, formats=["A4"]))
    assert r.verdict == SPRAWDZ
    assert "naprawy" in r.reasons[0]


def test_service_item_without_scope_is_check_not_register():
    assert run(item("USLUGA_SERWISOWA_DRUKU", 1)).verdict == SPRAWDZ


def test_no_service_keeps_threshold_rules():
    assert run_with_service(service(False, False, False, False, present=False), item("MFP", 1)).verdict == ODPUSCIC


def test_complete_service_in_price_inquiry_is_check():
    r = decide({"procedure_type": "ZAPYTANIE_O_INFORMACJE_CENOWA", "items": [], "print_service": service()})
    assert r.verdict == SPRAWDZ and "informację cenową" in r.reasons[0]


def test_price_inquiry_does_not_downgrade_qualifying_devices():
    r = decide({"procedure_type": "ZAPYTANIE_O_INFORMACJE_CENOWA", "print_service": service(),
                "items": [item("SERWER", 1)]})
    assert r.verdict == WPISAC


def test_complete_service_in_regular_tender_still_registers():
    r = decide({"procedure_type": "PRZETARG", "items": [], "print_service": service()})
    assert r.verdict == WPISAC


@pytest.mark.parametrize("cat,name", [
    ("PLOTER", "Ploter tnący"), ("PLOTER", "Ploter grawerujący"), ("PLOTER", "Plotter laserowy do cięcia"),
    ("DRUKARKA", "Drukarka etykiet"), ("DRUKARKA", "Drukarka do etykiet termicznych"),
    ("DRUKARKA", "Etykieciarka"), ("SKANER", "Skaner kodów kreskowych"), ("SKANER", "Skaner kodów"),
    ("SKANER", "Czytnik kodów kreskowych"),
])
def test_excluded_devices_do_not_qualify(cat, name):
    r = run(item(cat, 1, name=name))
    assert r.verdict == ODPUSCIC
    assert any("wyjątków" in x for x in r.reasons)


@pytest.mark.parametrize("cat,name", [
    ("PLOTER", "Ploter wielkoformatowy A0"), ("PLOTER", "Ploter atramentowy 36 cali"),
    ("DRUKARKA", "Drukarka laserowa A3"),
    ("SKANER", "Skaner dokumentów z separacją po kodach kreskowych"),
])
def test_regular_devices_still_qualify(cat, name):
    assert run(item(cat, 1, name=name, formats=["A3"])).verdict == WPISAC


def test_excluded_device_does_not_hide_real_one():
    r = run(item("PLOTER", 1, name="Ploter tnący"), item("SERWER", 1, name="Serwer rack"))
    assert r.verdict == WPISAC


def test_cutting_and_printing_plotter_goes_to_review():
    r = run(item("PLOTER", 1, name="Ploter tnąco-drukujący"))
    assert r.verdict == SPRAWDZ


def test_3d_printer_threshold_is_ten():
    assert run(item("DRUKARKA_3D", 9, name="Drukarka 3D")).verdict == ODPUSCIC
    assert run(item("DRUKARKA_3D", 10, name="Drukarka 3D")).verdict == WPISAC


def test_3d_printers_are_not_summed_with_regular_printers():
    r = run(item("DRUKARKA_3D", 6, name="Drukarka 3D", spec="a"), item("DRUKARKA", 6, name="Drukarka A4", spec="b"))
    assert r.verdict == ODPUSCIC


def option(cat, qty, **kw):
    return {**item(cat, qty, **kw), "option_right": True}


def test_option_right_items_do_not_count():
    r = run(item("LAPTOP", 8, name="Laptop"), option("LAPTOP", 2, name="Laptop (opcja)"))
    assert r.verdict == ODPUSCIC
    assert any("prawie opcji" in x for x in r.reasons)


def test_option_right_does_not_block_base_order():
    r = run(item("LAPTOP", 10, name="Laptop"), option("LAPTOP", 5, name="Laptop (opcja)"))
    assert r.verdict == WPISAC
    assert any("prawie opcji" in x for x in r.reasons)


def test_option_only_tender_is_dropped_with_note():
    r = run(option("SERWER", 1, name="Serwer"))
    assert r.verdict == ODPUSCIC
    assert any("prawie opcji" in x for x in r.reasons)


def grouped(cat, qty, group, **kw):
    return {**item(cat, qty, **kw), "spec_group": group}


def test_declared_different_spec_groups_do_not_trigger_sum_doubt():
    # odrzucone/1: 8 + 3 drukarek A4 w dwóch zadaniach, różne modele (mono i kolor)
    r = run(grouped("MFP", 8, "A", part="Zadanie 1", spec="mono"), grouped("MFP", 3, "B", part="Zadanie 2", spec="kolor"))
    assert r.verdict == ODPUSCIC


def test_same_spec_group_sums_across_parts_despite_different_descriptions():
    r = run(grouped("MFP", 8, "A", part="Zadanie 1", spec="opis jeden"), grouped("MFP", 3, "A", part="Zadanie 2", spec="opis dwa"))
    assert r.verdict == WPISAC


def test_sum_doubt_remains_without_spec_group_labels():
    r = run(item("MFP", 8, part="1", spec="mono"), item("MFP", 3, part="2", spec="kolor"))
    assert r.verdict == SPRAWDZ


def test_sum_doubt_remains_when_only_some_items_have_labels():
    r = run(grouped("MFP", 8, "A", part="1", spec="mono"), item("MFP", 3, part="2", spec="kolor"))
    assert r.verdict == SPRAWDZ


def conflicted(cat, qty, text, **kw):
    return {**item(cat, qty, **kw), "quantity_conflict": text}


def test_quantity_conflict_forces_review_and_is_explained():
    r = run(conflicted("LAPTOP", 8, "OPZ: 8 szt.; formularz cenowy: 10 szt.", name="Laptop"))
    assert r.verdict == SPRAWDZ
    assert any("Sprzeczne ilości" in x and "OPZ: 8 szt." in x for x in r.reasons)


def test_quantity_conflict_does_not_hide_other_qualifying_item():
    r = run(conflicted("LAPTOP", 8, "OPZ: 8; cenowy: 10"), item("SERWER", 1, name="Serwer"))
    assert r.verdict == WPISAC
    assert any("Sprzeczne ilości" in x for x in r.reasons)


def test_no_conflict_text_means_no_note():
    r = run(conflicted("LAPTOP", 8, "  "))
    assert r.verdict == ODPUSCIC


def test_printer_known_only_by_model_goes_to_check():
    # Same modele bez parametrów i formatu: może być A3 (próg 1), więc decyduje człowiek.
    r = run(item("DRUKARKA", 6, name="Drukarka Konica Minolta Bizhub C3300i",
                 spec="Drukarka Konica Minolta Bizhub C3300i, 6 szt."))
    assert r.verdict == SPRAWDZ


def test_printer_with_parameters_and_no_format_stays_a4():
    r = run(item("DRUKARKA", 6, name="Drukarka Konica Minolta Bizhub C3300i",
                 spec="Drukarka Konica Minolta Bizhub C3300i, kolorowa laserowa, 33 str/min, dupleks"))
    assert r.verdict == ODPUSCIC


def test_generic_printer_without_model_stays_a4():
    assert run(item("DRUKARKA", 2, name="Drukarka laserowa", spec="Drukarka laserowa")).verdict == ODPUSCIC


def test_model_only_printer_with_format_or_enough_pieces():
    assert run(item("DRUKARKA", 6, formats=["A4"], name="HP LaserJet 400", spec="HP LaserJet 400")).verdict == ODPUSCIC
    assert run(item("DRUKARKA", 10, name="HP LaserJet 400", spec="HP LaserJet 400")).verdict == WPISAC


def test_dynamics_365_is_not_office_suite():
    r = run(item("OPROGRAMOWANIE_BIUROWE", 100, name="D365 Finance Edu Sub Per User"),
            item("OPROGRAMOWANIE_BIUROWE", 80, name="Microsoft Dynamics 365 Supply Chain"))
    assert r.verdict == ODPUSCIC


def test_office_365_still_counts():
    assert run(item("OPROGRAMOWANIE_BIUROWE", 40, name="Microsoft Office 365 E3")).verdict == WPISAC


def test_doubtful_print_service_ignores_serviced_fleet():
    # Zapytanie cenowe o serwis: wykaz posiadanych urządzeń nie kwalifikuje przetargu sam z siebie.
    ps = service(False, False, True, True)
    r = decide({"procedure_type": "ZAPYTANIE_O_INFORMACJE_CENOWA", "print_service": ps,
                "items": [item("MFP", 75, formats=["A4"]), item("PLOTER", 1)]})
    assert r.verdict == SPRAWDZ


def test_doubtful_print_service_keeps_other_categories():
    ps = service(False, False, True, True)
    r = decide({"print_service": ps, "items": [item("SERWER", 1)]})
    assert r.verdict == WPISAC
