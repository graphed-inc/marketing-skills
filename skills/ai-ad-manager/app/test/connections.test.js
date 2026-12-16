"use strict";

// Offline checks for the Graphed connection transport (src/graphed_conn.js, meta_conn.js, google_conn.js).
// No network, no database: tool runs are faked. npm run test:app

const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const conns = require("../src/graphed_conn");
const metaConn = require("../src/meta_conn");
const googleConn = require("../src/google_conn");
const meta = require("../src/meta");
const google = require("../src/google");

const META_CONN = "con_meta_test";
const GOOGLE_CONN = "con_google_test";

describe("meta_conn: reads become GET_OBJECT", () => {
  it("object read passes top-level fields as a list", () => {
    const r = metaConn.readRequest("123?fields=name,targeting,campaign{name}");
    assert.deepEqual(r.input, { object_id: "123", fields: ["name", "targeting", "campaign{name}"] });
  });
  it("edge read becomes field expansion with its modifiers", () => {
    const r = metaConn.readRequest("act_9/adsets?fields=id,name,campaign{name}&limit=200");
    assert.equal(r.edge, "adsets");
    assert.deepEqual(r.input, { object_id: "act_9", fields: ["adsets.limit(200){id,name,campaign{name}}"] });
  });
  it("insights keep level, time_increment, time_range and the paging cursor", () => {
    const tr = encodeURIComponent(JSON.stringify({ since: "2026-12-01", until: "2026-12-15" }));
    const r = metaConn.readRequest(`act_9/insights?level=account&time_increment=1&limit=500&fields=spend,actions&time_range=${tr}&after=abc`);
    assert.equal(r.input.fields[0], 'insights.level(account).time_increment(1).limit(500).time_range({"since":"2026-12-01","until":"2026-12-15"}).after(abc){spend,actions}');
  });
  it("refuses params it would otherwise drop", () => {
    assert.throws(() => metaConn.readRequest("act_9/adsets?fields=id&access_token=x"), /unsupported Graph param/);
    assert.throws(() => metaConn.readRequest("123/ads/extra"), /unsupported Graph path/);
  });
  it("ids batch read is one read per id", () => {
    const r = metaConn.readRequest("?ids=1,2&fields=id,title");
    assert.deepEqual(r, { kind: "ids", ids: ["1", "2"], fields: ["id", "title"] });
  });
  it("splitFields only splits top-level commas", () => {
    assert.deepEqual(metaConn.splitFields("a,b{c,d},e.limit(5){f,g}"), ["a", "b{c,d}", "e.limit(5){f,g}"]);
  });
});

describe("meta_conn: writes map to connector tools or stop", () => {
  const cases = [
    ["123", { status: "PAUSED" }, "status"],
    ["123/copies", { adset_id: "456", status_option: "PAUSED" }, "copy_ad"],
    ["456/copies", { deep_copy: false, status_option: "PAUSED", campaign_id: "789" }, "copy_ad_set"],
    ["456", { name: "New", targeting: { age_min: 25 }, status: "PAUSED" }, "patch_ad_set"],
    ["act_9/advideos", { file_url: "https://x/v.mp4", name: "v" }, "upload_video"],
    ["act_9/adcreatives", { name: "c", object_story_spec: {} }, null],
    ["act_9/ads", { name: "a", adset_id: "1", creative: { creative_id: "2" } }, null],
    ["act_9/adimages", { bytes: "AAAA" }, null],
    ["123", { creative: { creative_id: "2" } }, null],
    ["456", { name: "n", targeting: {}, status: "PAUSED", daily_spend_cap: 5000 }, null],
  ];
  for (const [path, body, kind] of cases) it(`${path} ${Object.keys(body).join("+")} → ${kind}`, () => assert.equal(metaConn.classify(path, body), kind));
});

describe("google_conn: REST shapes ↔ connector tools", () => {
  it("search maps query and page token, keeps customer", () => {
    const r = googleConn.request("googleAds:search", { query: "SELECT campaign.id FROM campaign", pageToken: "p2" }, "8751573727");
    assert.equal(r.tool, "googleads:GOOGLEADS_SEARCH_GAQL");
    assert.deepEqual(r.input, { query: "SELECT campaign.id FROM campaign", page_token: "p2", customer_id: "8751573727" });
  });
  it("search rows come back camelCase", () => {
    const out = googleConn.response("search", { results: [{ ad_group: { id: "1", cpc_bid_micros: "100" }, metrics: { cost_micros: "5" } }], next_page_token: "n" });
    assert.deepEqual(out, { results: [{ adGroup: { id: "1", cpcBidMicros: "100" }, metrics: { costMicros: "5" } }], nextPageToken: "n" });
  });
  it("resource mutate wraps each operation in its family and snake-cases keys, not values", () => {
    const r = googleConn.request("adGroupAds:mutate", {
      operations: [{ updateMask: "status", update: { resourceName: "customers/1/adGroupAds/2~3", status: "PAUSED" } }],
      partialFailure: false, validateOnly: true,
    }, "1");
    assert.equal(r.tool, "googleads:GOOGLEADS_BATCH_MUTATE");
    assert.deepEqual(r.input, {
      mutate_operations: [{ ad_group_ad_operation: { update_mask: "status", update: { resource_name: "customers/1/adGroupAds/2~3", status: "PAUSED" } } }],
      validate_only: true, customer_id: "1",
    });
  });
  it("resource mutate answers { results: [{ resourceName }] }", () => {
    const out = googleConn.response("resource", { mutate_operation_responses: [{ ad_group_ad_result: { resource_name: "customers/1/adGroupAds/2~3" } }] });
    assert.deepEqual(out, { results: [{ resourceName: "customers/1/adGroupAds/2~3" }] });
  });
  it("googleAds:mutate keeps the family per operation", () => {
    const r = googleConn.request("googleAds:mutate", { mutateOperations: [{ campaignCriterionOperation: { create: { campaign: "customers/1/campaigns/2", negative: true, keyword: { text: "free", matchType: "EXACT" } } } }] }, "1");
    assert.deepEqual(r.input.mutate_operations, [{ campaign_criterion_operation: { create: { campaign: "customers/1/campaigns/2", negative: true, keyword: { text: "free", match_type: "EXACT" } } } }]);
  });
  it("refuses an unmapped endpoint", () => assert.throws(() => googleConn.request("billingSetups:mutate", { operations: [] }), /not mapped/));
});

describe("transport choice", () => {
  const calls = [];
  const env = { ...process.env };
  beforeEach(() => {
    calls.length = 0;
    delete process.env.META_ACCESS_TOKEN;
    delete process.env.META_AD_ACCOUNT_ID;
    delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
    delete process.env.GOOGLE_ADS_CUSTOMER_ID;
  });
  afterEach(() => { process.env = { ...env }; conns.setFake(null); });

  it("with no connection and no keys, nothing is configured", async () => {
    conns.setFake({ rows: {} });
    await conns.ensure({ force: true });
    assert.equal(meta.configured(), false);
    assert.equal(google.configured(), false);
    assert.match((await meta.verify()).error, /not connected/);
  });

  it("a stored Meta connection carries reads and pauses, and the account picked in the app", async () => {
    conns.setFake({
      rows: { meta: { provider: "meta", conn_id: META_CONN, status: "active", account_ref: "act_1234567890" } },
      tool: async (id, input, c) => {
        calls.push({ id, input, c });
        if (id === "metaads:METAADS_GET_OBJECT") return { successful: true, data: { name: "Graphed", account_status: 1, currency: "USD" } };
        return { successful: true, data: { success: true } };
      },
    });
    await conns.ensure({ force: true });
    assert.equal(meta.transport(), "connection");
    assert.equal(meta.accountId(), "act_1234567890");
    const v = await meta.verify();
    assert.equal(v.ok, true);
    assert.equal(v.account.name, "Graphed");
    assert.equal(calls[0].c, META_CONN);
    calls.length = 0;
    process.env.ACTUATOR_LIVE = "true";
    await meta.setAdStatus("120000000000000001", "PAUSED");
    assert.deepEqual(calls.map((x) => [x.id, x.input]), [["metaads:METAADS_SET_AD_OBJECT_STATUS", { object_id: "120000000000000001", status: "PAUSED" }]]);
  });

  it("creating a creative over the connection stops with a clear message when there is no token", async () => {
    conns.setFake({ rows: { meta: { provider: "meta", conn_id: META_CONN, status: "active", account_ref: "act_1" } }, tool: async () => ({ successful: true, data: {} }) });
    await conns.ensure({ force: true });
    await assert.rejects(metaConn.post("act_1/adcreatives", { name: "c" }, META_CONN), (e) => e.connectorGap && /META_ACCESS_TOKEN/.test(e.message));
  });

  it("a pending sign-in is not a connection", async () => {
    conns.setFake({ rows: { google: { provider: "google", conn_id: GOOGLE_CONN, status: "pending", account_ref: null } } });
    await conns.ensure({ force: true });
    assert.equal(google.transport(), null);
  });

  it("a Google connection carries search with the picked customer", async () => {
    conns.setFake({
      rows: { google: { provider: "google", conn_id: GOOGLE_CONN, status: "active", account_ref: "8751573727" } },
      tool: async (id, input, c) => { calls.push({ id, input, c }); return { successful: true, data: { results: [{ campaign: { id: "1", name: "x" } }] } }; },
    });
    await conns.ensure({ force: true });
    assert.equal(google.configured(), true);
    const rows = await google.search("SELECT campaign.id, campaign.name FROM campaign");
    assert.deepEqual(rows, [{ campaign: { id: "1", name: "x" } }]);
    assert.equal(calls[0].input.customer_id, "8751573727");
    assert.equal(calls[0].c, GOOGLE_CONN);
  });

  it("a failed tool run surfaces the platform's message", async () => {
    conns.setFake({
      rows: { meta: { provider: "meta", conn_id: META_CONN, status: "active", account_ref: "act_1" } },
      tool: async () => ({ successful: false, error: JSON.stringify({ error: { message: "Invalid parameter", error_user_msg: "The ad set is at the 50-ad cap" } }) }),
    });
    await conns.ensure({ force: true });
    await assert.rejects(metaConn.post("123", { status: "PAUSED" }, META_CONN), /50-ad cap/);
  });
});

describe("new Meta ads by copying a template", () => {
  const calls = [];
  const spec = {
    name: "Launch — creative",
    url_tags: "utm_source=facebook&utm_campaign=x",
    object_story_spec: { page_id: "758", instagram_user_id: "1784" },
    asset_feed_spec: {
      images: [{ hash: "h_feed", adlabels: [{ name: "img_feed" }] }, { hash: "h_tall", adlabels: [{ name: "img_tall" }] }],
      bodies: [{ text: "Body" }], titles: [{ text: "Title" }], link_urls: [{ website_url: "https://example.com/" }],
      asset_customization_rules: [{ image_label: { name: "img_feed" } }, { image_label: { name: "img_tall" } }],
      ad_formats: ["SINGLE_IMAGE"],
    },
  };
  const madeLike = (over = {}) => ({ id: "cr_new", ...spec, name: "auto", ...over });
  afterEach(() => { conns.setFake(null); calls.length = 0; delete process.env.META_TEMPLATE_AD_ID; });
  const fake = (made) => async (id, input) => {
    calls.push([id.replace("metaads:METAADS_", ""), input]);
    if (id.endsWith("COPY_AD_OBJECT")) return { successful: true, data: { copied_ad_id: "ad_new" } };
    if (id.endsWith("GET_OBJECT")) return { successful: true, data: { id: "ad_new", creative: made } };
    return { successful: true, data: { success: true } };
  };

  it("copies paused with the creative as the override, checks it, renames, then sets the status", async () => {
    conns.setFake({ rows: {}, tool: fake(madeLike()) });
    const r = await metaConn.createAdByCopy({ templateAdId: "ad_tpl", adSetId: "as_1", name: "Launch", status: "ACTIVE", creative: spec }, META_CONN);
    assert.deepEqual(r, { id: "ad_new", adId: "ad_new", creativeId: "cr_new", templateAdId: "ad_tpl" });
    assert.deepEqual(calls.map((c) => c[0]), ["COPY_AD_OBJECT", "GET_OBJECT", "RENAME_AD_OBJECT", "SET_AD_OBJECT_STATUS"]);
    const copy = calls[0][1];
    assert.equal(copy.status_option, "PAUSED");
    assert.equal(copy.destination_parent_id, "as_1");
    assert.equal(copy.creative_parameters.name, undefined);
    assert.deepEqual(copy.creative_parameters.asset_feed_spec, spec.asset_feed_spec);
    assert.deepEqual(calls[3][1], { object_id: "ad_new", status: "ACTIVE" });
  });

  it("deletes the copy when Meta made something else", async () => {
    conns.setFake({ rows: {}, tool: fake(madeLike({ url_tags: "utm_campaign=template" })) });
    await assert.rejects(
      metaConn.createAdByCopy({ templateAdId: "ad_tpl", adSetId: "as_1", name: "Launch", creative: spec }, META_CONN),
      /deleted: url_tags/
    );
    assert.deepEqual(calls.at(-1), ["DELETE_AD_OBJECT", { object_id: "ad_new", object_type: "AD" }]);
    assert.ok(!calls.some((c) => c[0] === "RENAME_AD_OBJECT"));
  });

  it("a trailing slash Meta adds to a link is not a difference", () => {
    assert.deepEqual(metaConn.creativeDiffs({ object_story_spec: { link_data: { link: "https://a.com" } } }, { object_story_spec: { link_data: { link: "https://a.com/" } } }), []);
  });

  it("picks a template of the same format from the destination ad set", async () => {
    conns.setFake({
      rows: { meta: { provider: "meta", conn_id: META_CONN, status: "active", account_ref: "act_1" } },
      tool: async (id, input) => {
        calls.push([id, input]);
        return { successful: true, data: { ads: { data: [
          { id: "ad_single", creative: { object_story_spec: {} } },
          { id: "ad_video", creative: { asset_feed_spec: { videos: [{ video_id: "v" }] } } },
          { id: "ad_multi", creative: { asset_feed_spec: { ad_formats: ["SINGLE_IMAGE"] } } },
        ] } } };
      },
    });
    await conns.ensure({ force: true });
    assert.equal(await meta.templateAdFor("as_1", spec), "ad_multi");
    assert.equal(await meta.templateAdFor("as_1", { object_story_spec: { link_data: {} } }), "ad_single");
    assert.equal(await meta.templateAdFor("as_1", { asset_feed_spec: { videos: [{ video_id: "x" }] } }), "ad_video");
    process.env.META_TEMPLATE_AD_ID = "ad_pinned";
    assert.equal(await meta.templateAdFor("as_1", spec), "ad_pinned");
  });

  it("a picture URL is imported first: Meta refuses a copy that names one", async () => {
    let copied = null;
    conns.setFake({
      rows: { meta: { provider: "meta", conn_id: META_CONN, status: "active", account_ref: "act_1" } },
      tool: async (id, input) => {
        const t = id.replace("metaads:METAADS_", "");
        calls.push([t, input]);
        if (t === "CREATE_AD_CREATIVE") return { successful: true, data: { id: "cr_tmp" } };
        if (t === "COPY_AD_OBJECT") { copied = input.creative_parameters; return { successful: true, data: { copied_ad_id: "ad_new" } }; }
        if (t === "GET_OBJECT" && input.object_id === "cr_tmp") return { successful: true, data: { image_hash: "h_img" } };
        if (t === "GET_OBJECT" && input.object_id === "ad_new") return { successful: true, data: { id: "ad_new", creative: { id: "cr_new", ...copied } } };
        if (t === "GET_OBJECT") return { successful: true, data: { ads: { data: [{ id: "ad_tpl", creative: { object_story_spec: {} } }] } } };
        return { successful: true, data: { success: true } };
      },
    });
    await conns.ensure({ force: true });
    const single = { url_tags: "utm_campaign=x", object_story_spec: { page_id: "758", link_data: { link: "https://example.com", name: "T", message: "B", picture: "https://example.com/a.jpg" } } };
    const r = await meta.createCreativeAndAd({ acct: "act_1", spec: single, adSetId: "as_1", name: "Launch", status: "PAUSED" });
    assert.equal(r.adId, "ad_new");
    assert.equal(copied.object_story_spec.link_data.image_hash, "h_img");
    assert.equal(copied.object_story_spec.link_data.picture, undefined);
    assert.ok(calls.some((c) => c[0] === "DELETE_AD_OBJECT" && c[1].object_id === "cr_tmp"));
  });

  it("one image used for two sizes is one entry carrying both labels", () => {
    const placements = { platforms: ["facebook", "instagram"], positions: { facebook: ["feed", "story"], instagram: ["stream", "story"] } };
    const pkg = { name: "L", link: "https://example.com", headline: "T", primaryText: "B", cta: "Sign up" };
    const ctx = { pageId: "758", igActor: "1784", placements, urlTags: "utm_campaign=x" };
    const same = meta.buildCreativeSpec(pkg, ctx, { mode: "multi", sizeKeys: ["square", "vertical"], hashes: { square: "h1", vertical: "h1" } });
    assert.deepEqual(same.asset_feed_spec.images, [{ hash: "h1", adlabels: [{ name: "square" }, { name: "vertical" }] }]);
    assert.equal(same.asset_feed_spec.asset_customization_rules.length, 2);
    const two = meta.buildCreativeSpec(pkg, ctx, { mode: "multi", sizeKeys: ["square", "vertical"], hashes: { square: "h1", vertical: "h2" } });
    assert.equal(two.asset_feed_spec.images.length, 2);
  });

  it("imports an image through a throwaway creative and deletes it", async () => {
    conns.setFake({
      rows: {},
      tool: async (id, input) => {
        calls.push([id.replace("metaads:METAADS_", ""), input]);
        if (id.endsWith("CREATE_AD_CREATIVE")) return { successful: true, data: { id: "cr_tmp" } };
        if (id.endsWith("GET_OBJECT")) return { successful: true, data: { image_hash: "h_new" } };
        return { successful: true, data: { success: true } };
      },
    });
    const h = await metaConn.importImage("https://files.example.com/a.png", { accountId: "act_1", pageId: "758" }, META_CONN);
    assert.equal(h, "h_new");
    assert.equal(calls[0][1].creative.image_url, "https://files.example.com/a.png");
    assert.deepEqual(calls.at(-1), ["DELETE_AD_OBJECT", { object_id: "cr_tmp", object_type: "AD_CREATIVE" }]);
  });

  it("previews go to the preview tool with the creative as an object", () => {
    const r = metaConn.previewRequest(`act_1/generatepreviews?ad_format=MOBILE_FEED_STANDARD&creative=${encodeURIComponent(JSON.stringify({ name: "c" }))}`);
    assert.deepEqual(r, { ad_account_id: "act_1", ad_format: "MOBILE_FEED_STANDARD", creative: { name: "c" } });
    assert.equal(metaConn.previewRequest("act_1/ads?fields=id"), null);
  });
});
