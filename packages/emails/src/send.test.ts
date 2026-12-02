import { describe, expect, it } from "vitest";
import {
  type EmailSender,
  MemoryEmailSender,
  sendSignInOtpEmail,
} from "./send";

describe("sendSignInOtpEmail", () => {
  it("sends the sign-in code to the normalized recipient", async () => {
    const sender = new MemoryEmailSender();

    await sendSignInOtpEmail(
      {
        email: "  Person@Domain.COM  ",
        otp: "654321",
      },
      {
        sender,
      },
    );

    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]).toMatchObject({
      to: ["person@domain.com"],
      subject: "Your login code - Baretext",
    });
    expect(sender.sent[0]?.react).toBeDefined();
  });

  it("propagates transport errors when sender fails", async () => {
    const failingSender: EmailSender = {
      send: async () => {
        throw new Error("Network timeout contacting SMTP/API");
      },
    };

    await expect(
      sendSignInOtpEmail(
        {
          email: "user@example.com",
          otp: "123456",
        },
        {
          sender: failingSender,
        },
      ),
    ).rejects.toThrow("Network timeout contacting SMTP/API");
  });
});
