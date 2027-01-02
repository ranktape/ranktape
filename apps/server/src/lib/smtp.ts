import { createTransport, type Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import { config } from '../config';

export interface Letter {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
  attachments?: Array<{ filename: string; content: string }>;
}

/** One connection, kept open between letters, and made again when the address in the settings changes. */
let transport: { url: string; mail: Transporter } | null = null;

function open(url: string): Transporter {
  if (transport?.url !== url) {
    transport?.mail.close();
    transport = {
      url,
      mail: createTransport({
        url,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 30_000,
      } as SMTPTransport.Options),
    };
  }
  return transport.mail;
}

/**
 * True when the mail server took it. `key` becomes the letter's id, so one that is sent a second time after a crash is the
 * same letter to the mailbox, not a second one.
 */
export async function sendBySmtp(letter: Letter, key?: string): Promise<boolean> {
  try {
    await open(config.email.smtpUrl).sendMail({
      ...letter,
      messageId: key ? `<${key.replace(/[^\w.-]+/g, '-')}@${new URL(config.appUrl).hostname}>` : undefined,
      attachments: letter.attachments?.map((a) => ({ ...a, encoding: 'base64' })),
    });
    return true;
  } catch (e) {
    console.error('[email] the mail server said no:', (e as Error).message);
    return false;
  }
}
