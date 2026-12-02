import cron from "node-cron";
import {
  AssignmentModel as Assignment,
  EventModel as Event,
} from "../../models/index.js";
import { sendEmail } from "../../utils/index.js";

const TZ = "America/Indiana/Indianapolis";
const ACTIVE_STATUSES = [
  "confirmed",
  "ready_to_assign",
  "reminder_sent",
  "in_progress",
];

const escapeHtml = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

const eventAddress = (location = {}) =>
  location.formatted ||
  [
    location.address1,
    location.address2,
    location.city,
    location.state,
    location.zipcode,
  ]
    .filter(Boolean)
    .join(", ");

const formatWhen = (event) => {
  const timeZone = event.timezone || event.location?.timezone || TZ;
  const format = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
  return `${format.format(new Date(event.startAt))} (${timeZone})`;
};

export const procurementList = (event) => {
  if (!event.options?.procurementRequested) return [];
  return (event.options.procurementItems || [])
    .map((item) => ({
      name: String(item?.name || item?.item || "").trim(),
      qty: Math.max(1, Number(item?.qty) || 1),
    }))
    .filter((item) => item.name);
};

const procurementSections = (event) => {
  if (!event.options?.procurementRequested) return { html: "", text: "" };
  const items = procurementList(event);
  const htmlItems = items.length
    ? items
        .map(
          (item) =>
            `<li>${escapeHtml(item.name)} &times; ${escapeHtml(item.qty)}</li>`
        )
        .join("")
    : "<li>The procurement list is still being finalized. Check the event before purchasing.</li>";
  const textItems = items.length
    ? items.map((item) => `- ${item.name} x ${item.qty}`).join("\n")
    : "- The procurement list is still being finalized. Check the event before purchasing.";
  return {
    html: `<h3>Procurement needed</h3><p>Tipsyverse is scheduled to procure the following items:</p><ul>${htmlItems}</ul>`,
    text: `\nProcurement needed:\n${textItems}`,
  };
};

export const buildEvent48hEmail = ({ event, recipientName, audience }) => {
  const procurement = procurementSections(event);
  const code = event.shortCode || event._id;
  const isCustomer = audience === "customer";
  const title = "48-hour Event Reminder";
  const subject = `48-hour reminder — ${code}`;
  const where = eventAddress(event.location) || "Location pending";
  const intro = isCustomer
    ? "Your Tipsyverse event is coming up in about 48 hours."
    : "You are assigned to this event, which starts in about 48 hours.";
  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.45">
      <h2>48-hour reminder</h2>
      <p>Hi ${escapeHtml(recipientName || "there")},</p>
      <p>${intro}</p>
      <ul>
        <li><strong>Event:</strong> ${escapeHtml(code)}</li>
        <li><strong>When:</strong> ${escapeHtml(formatWhen(event))}</li>
        <li><strong>Where:</strong> ${escapeHtml(where)}</li>
        <li><strong>Main contact:</strong> ${escapeHtml(event.contact?.fullName || "Not provided")}</li>
      </ul>
      ${procurement.html}
      <p>Please review the event details and contact Tipsyverse promptly if anything is incorrect.</p>
    </div>`;
  const text = [
    "48-hour reminder",
    `Hi ${recipientName || "there"},`,
    intro,
    `Event: ${code}`,
    `When: ${formatWhen(event)}`,
    `Where: ${where}`,
    `Main contact: ${event.contact?.fullName || "Not provided"}`,
    procurement.text,
    "Please review the event details and contact Tipsyverse promptly if anything is incorrect.",
  ]
    .filter(Boolean)
    .join("\n");
  return { title, subject, html, text };
};

export async function sendEvent48hReminders({ now = new Date() } = {}) {
  const in48h = new Date(now.getTime() + 48 * 60 * 60 * 1000);
  const events = await Event.find({
    status: { $in: ACTIVE_STATUSES },
    startAt: { $gt: now, $lte: in48h },
    $or: [
      { assignee48hReminderSentAt: null },
      { customer48hReminderSentAt: null },
    ],
  })
    .limit(200)
    .lean();

  let assignees = 0;
  let customers = 0;
  for (const event of events) {
    const assignments = await Assignment.find({
      event: event._id,
      status: { $in: ["active", "assigned"] },
    })
      .populate({ path: "bartenderUser", select: "fullName name email" })
      .lean();
    const assignedPeople = assignments
      .map((assignment) => assignment.bartenderUser)
      .filter((person) => person?.email);

    if (!event.assignee48hReminderSentAt) {
      for (const person of assignedPeople) {
        await sendEmail({
          to: person.email,
          ...buildEvent48hEmail({
            event,
            recipientName: person.fullName || person.name,
            audience: "assignee",
          }),
        });
        assignees += 1;
      }
      // Mark an event with no current assignees too; assignment itself has its
      // own notification, and this prevents an endless retry every 15 minutes.
      await Event.updateOne(
        { _id: event._id, assignee48hReminderSentAt: null },
        { $set: { assignee48hReminderSentAt: new Date() } }
      );
    }

    if (!event.customer48hReminderSentAt && event.contact?.email) {
      await sendEmail({
        to: event.contact.email,
        ...buildEvent48hEmail({
          event,
          recipientName: event.contact.fullName,
          audience: "customer",
        }),
      });
      await Event.updateOne(
        { _id: event._id, customer48hReminderSentAt: null },
        { $set: { customer48hReminderSentAt: new Date() } }
      );
      customers += 1;
    }
  }
  return { events: events.length, assignees, customers };
}

const tenMinuteEvent48hReminderJob = () =>
  cron.schedule(
    "*/15 * * * *",
    async () => {
      const result = await sendEvent48hReminders();
      console.log("✅ 48h event reminders processed:", result);
    },
    { timezone: TZ }
  );

export default tenMinuteEvent48hReminderJob;
