import assert from "node:assert/strict";
import test from "node:test";
import { EventModel } from "../models/index.js";
import {
  buildEvent48hEmail,
  procurementList,
} from "../jobs/libs/tenMinuteEvent48hReminder.job.js";

const event = {
  _id: "event-1",
  shortCode: "EVT-48",
  startAt: "2026-12-04T23:00:00.000Z",
  timezone: "America/Indiana/Indianapolis",
  location: { formatted: "100 Main St, Indianapolis, IN" },
  contact: { fullName: "Main Contact", email: "main@example.com" },
  options: {
    procurementRequested: true,
    procurementItems: [
      { name: "Ice", qty: 4 },
      { name: "Limes", qty: 2 },
    ],
  },
};

test("event schema tracks 48-hour delivery separately by audience", () => {
  assert.ok(EventModel.schema.path("assignee48hReminderSentAt"));
  assert.ok(EventModel.schema.path("customer48hReminderSentAt"));
});

test("48-hour reminder includes procurement items when procurement is needed", () => {
  assert.deepEqual(procurementList(event), [
    { name: "Ice", qty: 4 },
    { name: "Limes", qty: 2 },
  ]);
  const email = buildEvent48hEmail({
    event,
    recipientName: "Alex",
    audience: "assignee",
  });
  assert.match(email.subject, /48-hour reminder/);
  assert.match(email.html, /Procurement needed/);
  assert.match(email.html, /Ice/);
  assert.match(email.text, /Limes x 2/);
});

test("48-hour reminder omits procurement section when it is not requested", () => {
  const email = buildEvent48hEmail({
    event: { ...event, options: { procurementRequested: false } },
    recipientName: "Main Contact",
    audience: "customer",
  });
  assert.doesNotMatch(email.html, /Procurement needed/);
  assert.doesNotMatch(email.text, /Procurement needed/);
});
