import cron from "node-cron";
import {
  AssignmentModel as Assignment,
  EventModel as Event,
} from "../../models/index.js";
import { sendEmail } from "../../utils/index.js";
import { getRequiredBartenderCount } from "../../utils/libs/eventSummary.js";
import { syncEventPaymentPolicy } from "../../utils/libs/syncEventPaymentPolicy.js";

const checkCompletedEvents = async () => {
  try {
    const now = new Date(); // UTC

    const endedEvents = await Event.find({
      status: {
        $in: ["confirmed", "submitted", "ready_to_assign", "selecting", "bidding"],
      },
      endAt: { $lte: now },
      completionEmailSentAt: null,
    }).limit(200);

    let processed = 0;

    for (const event of endedEvents) {
      // Detail/repricing saves historically could restore a stale workflow
      // status after assignment. Recover only when staffing proves that the
      // ended event had reached the fully assigned state.
      if (event.status !== "confirmed") {
        const requiredBartenders = getRequiredBartenderCount(event, 1);
        const assignedBartenders = await Assignment.countDocuments({
          event: event._id,
          status: "active",
        });
        if (requiredBartenders <= 0 || assignedBartenders < requiredBartenders) {
          continue;
        }
      }

      await syncEventPaymentPolicy(event._id);
      const updated = await Event.updateOne(
        {
          _id: event._id,
          status: event.status,
          completionEmailSentAt: null,
        },
        {
          $set: {
            status: "completed",
            completedAt: now,
            completionEmailSentAt: now,
          },
        }
      );

      if (!updated.modifiedCount) continue;

      const recipient = event.contact.email;
       

      if (recipient) {
        await sendEmail({
          to: recipient,
          subject: `Event ${event.shortCode} Completed — Please review your bartender(s)`,
          title: `Event ${event.shortCode} Completed`,
          html: `
            <p>Your event has been successfully <b>completed</b>.</p>
            <p>Thank you for choosing Tipsyverse for your event.</p>
            <p>
            Your feedback helps us recognize outstanding bartenders and continue delivering
            high-quality experiences for our community.
            </p>
            <p>The review only takes a minute and helps future guests make confident decisions.</p>
            <p style="margin-top:16px;">
            <a
                href="${process.env.PUBLIC_APP_URL}/my-events"
                class="button"
                "
            >
                Leave a Bartender Review
            </a>
            </p>
            <p style="margin-top:20px;">
            If you have any questions or feedback about your experience, we’re here to help.
            </p>
            <p>— The Tipsyverse Team 🍸</p>
          `,
        });
      }

      processed++;
    }

    console.log(`✅ Completion pass done. Processed: ${processed}`);
  } catch (err) {
    console.error("❌ Error during event completed check:", err.message);
    console.error(err);
  }
};

const tenMinuteCheckCompletedEventsJob = () => {
  return cron.schedule("*/10 * * * *", async () => {
    console.log(`⏱️ 10 minute event complete check job triggered.`);
    await checkCompletedEvents();
  });
};

export default tenMinuteCheckCompletedEventsJob;
