// Sends the invitation to Party B. Without SMTP settings the mail is printed to
// the server log instead, and the app shows the invite link to Party A.

import nodemailer from 'nodemailer';
import { config, smtpConfigured } from './config.js';

export async function sendInvite({ to, toName, fromName, link }) {
  const subject = `${fromName || 'A buyer'} invited you to a product gap room`;
  const text = `Hello ${toName || ''},

${fromName || 'A buyer'} (Party A) has uploaded their product material to a Kidlin ProductGap room and invites you, as Party B, the seller, to do the same.

Kidlin ProductGap compares the two products in a clean room. Neither side sees the other's files. You can read the exact prompt in the room before anything runs, both sides receive the same capability report, and all uploads are deleted afterwards.

Open your side of the room:
${link}

Upload your documents and demo recordings, read the prompt, then press Go. The analysis starts when both sides have pressed Go.

Kidlin ProductGap`;

  if (!smtpConfigured()) {
    console.log(`[mail] SMTP not configured. Invitation for ${to}:\n${text}`);
    return { delivered: false };
  }
  const transport = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.port === 465,
    requireTLS: config.smtp.requireTls,
    ...(config.smtp.name ? { name: config.smtp.name } : {}),
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
  });
  await transport.sendMail({ from: config.smtp.from, to, subject, text });
  return { delivered: true };
}
