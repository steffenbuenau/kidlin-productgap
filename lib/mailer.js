// Sends the invitation to Party B. Without SMTP settings the mail is printed to
// the server log instead, and the app shows the invite link to Party A.

import nodemailer from 'nodemailer';
import { config, smtpConfigured } from './config.js';

export async function sendInvite({ to, toName, fromName, link }) {
  const subject = `${fromName || 'A counterparty'} invited you to an anonymous product gap analysis`;
  const text = `Hello ${toName || ''},

${fromName || 'Your counterparty'} has uploaded their product material to a Kidlin ProductGap deal room and invites you to do the same.

Kidlin ProductGap compares the two products with a fixed, anonymous review prompt. Neither side sees the other's files. Only the final report is shared, and all uploads are deleted after the analysis.

Open your side of the room:
${link}

Upload your documents and product videos, then press Go. The analysis starts when both sides have pressed Go.

Kidlin ProductGap`;

  if (!smtpConfigured()) {
    console.log(`[mail] SMTP not configured. Invitation for ${to}:\n${text}`);
    return { delivered: false };
  }
  const transport = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.port === 465,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
  });
  await transport.sendMail({ from: config.smtp.from, to, subject, text });
  return { delivered: true };
}
