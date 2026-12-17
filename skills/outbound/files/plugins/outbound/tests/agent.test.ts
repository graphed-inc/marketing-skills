import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  buildPrompt,
  looksGarbled,
  parseAgentDecision,
  replySubject,
} from "../agent.js";
import { checkModelReply, withModelRepair } from "../model-contract.js";
import {
  jobDisposition,
  playbookReady,
  STARTER_PLAYBOOK,
} from "../playbook-shared.js";

describe("parseAgentDecision", () => {
  const payload = {
    reasoning: "They asked what it costs.",
    action: "reply",
    deal_status: "negotiating",
    reply_subject: "Re: pricing",
    reply_body: "Happy to walk through it.",
    escalation_reason: null,
    summary_for_owner: null,
  };

  it("reads a structured decision", () => {
    const decision = parseAgentDecision(payload);
    assert.equal(decision.action, "reply");
    assert.equal(decision.reply_body, "Happy to walk through it.");
  });

  it("rejects unknown actions and unsafe reply text", () => {
    assert.throws(() => parseAgentDecision({ ...payload, action: "send" }));
    assert.throws(() =>
      parseAgentDecision({ ...payload, reply_body: "<p>HTML</p>" }),
    );
  });
});

describe("looksGarbled", () => {
  it("flags a leaked escape and a triple repeat", () => {
    assert.equal(looksGarbled("See you then."), false);
    assert.equal(looksGarbled("hello \\n there"), true);
    assert.equal(looksGarbled("yes yes yes"), true);
  });
});

describe("replySubject", () => {
  it("adds a single Re prefix", () => {
    assert.equal(replySubject("Re: Re: Hello", "Fallback"), "Re: Hello");
    assert.equal(replySubject("", "Hello"), "Re: Hello");
  });
});

describe("playbook gates", () => {
  it("treats the starter document as incomplete", () => {
    assert.equal(playbookReady(STARTER_PLAYBOOK), false);
    assert.equal(
      jobDisposition("auto-send", STARTER_PLAYBOOK),
      "skip-incomplete",
    );
  });

  it("lets a finished playbook draft or send", () => {
    const ready = STARTER_PLAYBOOK.replace(
      "FILL IN BEFORE GOING LIVE",
      "ready",
    );
    assert.equal(playbookReady(ready), true);
    assert.equal(jobDisposition("draft", ready), "draft");
    assert.equal(jobDisposition("auto-send", ready), "auto-send");
    assert.equal(jobDisposition("off", ready), "skip-off");
  });
});

it("keeps the full playbook and newest mail within the gateway limit, even on repair", async () => {
  const playbook = "Campaign instructions. ".padEnd(12_000, "P");
  const thread = Array.from({ length: 12 }, (_, index) => ({
    body: `Message ${index} content. `.padEnd(4_000, "M"),
    direction: "inbound" as const,
    subject: `Message ${index}`,
    from: "lead@example.com",
    timestamp: "2026-12-12",
  }));
  const prompt = buildPrompt({ playbook, thread, model: "openai/gpt-4o-mini" });
  const lengths: number[] = [];
  const invalid = checkModelReply({ reply_body: "x".repeat(32_000) }, parseAgentDecision);
  await withModelRepair(prompt, async (request, previous) => {
    const content = request.messages.map((message) => message.content).join("");
    lengths.push(content.length);
    assert.ok(content.includes(playbook));
    assert.ok(content.includes(thread[11]?.body ?? "missing newest mail"));
    assert.ok(content.includes("Email thread, oldest first."));
    if (previous) assert.ok(content.includes("Correct the response"));
    return {
      value: "reply",
      invalid: !previous && !invalid.ok ? invalid : undefined,
    };
  });
  assert.equal(lengths.length, 2);
  const largest = Math.max(...lengths);
  assert.ok(largest <= 32_000, `Largest request: ${largest} characters`);
  const mail = prompt.messages[1]?.content;
  assert.equal(typeof mail, "string");
  assert.ok(typeof mail === "string" && !mail.includes("Subject: Message 0\n"));
});
