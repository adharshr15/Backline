import json
from types import SimpleNamespace

from data_gen import gen_text as g

BAND = {"kind": "BAND", "id": "rs_b_1", "city": "houston", "genres": ["shoegaze"], "popularity": 3.1, "name": "Tmpl", "bio": "x"}
SHOW = {"kind": "SHOW", "id": "rs_s_1", "city": "austin", "status": "CONFIRMED",
        "lineup": [{"id": "rs_b_1", "name": "Tmpl"}], "venue": {"id": "rs_v_1", "name": "Room"}, "notes": "n"}


def message(payload, stop_reason="end_turn"):
    return SimpleNamespace(stop_reason=stop_reason, content=[SimpleNamespace(type="text", text=json.dumps(payload))])


def test_brief_never_leaks_templated_text():
    brief = g.entity_brief(BAND)
    assert "name" not in brief and "bio" not in brief
    assert brief["city"] == "Houston, TX" and brief["popularity"] == "well known"


def test_plan_skips_cached_and_chunks():
    bands = [{**BAND, "id": f"rs_b_{i}"} for i in range(60)]
    reqs = g.plan_requests(bands, cached={"rs_b_0"}, kinds=["BAND"], limit=None)
    assert [len(ch) for _, _, ch in reqs] == [25, 25, 9]
    assert len({c for c, _, _ in reqs}) == len(reqs)


def test_request_uses_structured_output_with_kind_fields():
    params = g.request_params("SHOW", [SHOW], "m")
    schema = params["output_config"]["format"]["schema"]
    assert schema["properties"]["items"]["items"]["required"] == ["id", "notes"]
    assert "Tmpl" in params["messages"][0]["content"]


def test_parse_drops_unknown_ids_blank_fields_and_refusals():
    msg = message({"items": [{"id": "rs_b_1", "name": " Moth Choir ", "bio": "b"}, {"id": "rs_b_9", "name": "x", "bio": "y"},
                             {"id": "rs_b_1", "name": "dupe", "bio": "z"}]})
    assert g.parse_items("BAND", [BAND], msg) == [{"id": "rs_b_1", "name": "Moth Choir", "bio": "b"}]
    assert g.parse_items("BAND", [BAND], message({"items": [{"id": "rs_b_1", "name": "", "bio": "b"}]})) == []
    assert g.parse_items("BAND", [BAND], message({}, stop_reason="refusal")) == []


def test_dedupe_keeps_bio_but_drops_taken_name():
    rows = g.dedupe_names([{"id": "a", "name": "Same", "bio": "1"}, {"id": "b", "name": "same", "bio": "2"}],
                          existing=[])
    assert rows == [{"id": "a", "name": "Same", "bio": "1"}, {"id": "b", "bio": "2"}]
