"use strict";

// THE canonical Meta conversion definition. One place, because this used to live
// in two (channels.js + pauser.js) with a "keep them in step" comment, and they
// stayed in step while being wrong in step.
//
// WHY ONE ID AND NOT TWO -----------------------------------------------------
// A Meta account often has two custom conversions that are not "current + legacy"
// but two rules on the same pixel matching the same thank-you page, so a single
// form submit fires BOTH. Summing them double-counts every conversion. Check at
// ad x day grain: when one series is a strict superset of the other, count only
// the complete one (it should match Meta Ads Manager exactly).
//
// That is NOT a double-installed pixel. A duplicate pixel would inflate each
// custom conversion on its own and push landing_page_view above link_click.
//
// The real cleanup lives in Meta Events Manager: archive the redundant custom
// conversion. Until then, count one: the id set in clients/sources.json.
const THANKYOU_ACTION = require("./sources").META_CONVERSION; // clients/sources.json meta.conversion_action

// The redundant twin. Kept named, not deleted, so the next person who finds it in
// the actions table knows why it is excluded rather than "rediscovering" it.
const THANKYOU_ACTION_REDUNDANT = null;

// SQL fragment for `action_type IN (...)`. Single-element today; the shape stays
// list-friendly in case a genuinely additional conversion event is ever added.
const THANKYOU_IN = `'${THANKYOU_ACTION}'`;

module.exports = { THANKYOU_ACTION, THANKYOU_ACTION_REDUNDANT, THANKYOU_IN };
