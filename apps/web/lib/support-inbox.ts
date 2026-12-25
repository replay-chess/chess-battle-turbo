// The one support address the product shows and mails from (fix-r22 C). hello@playchess.tech is the only mailbox that
// exists today (shatranj.tech has no mail yet), so it stays the default; a deployment can name another with
// NEXT_PUBLIC_SUPPORT_INBOX (public: it is shown on pages; inlined at build).
export const SUPPORT_INBOX: string = process.env.NEXT_PUBLIC_SUPPORT_INBOX?.trim() || "hello@playchess.tech";
