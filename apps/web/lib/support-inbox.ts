// The one support address the product shows and mails from (fix-r22 C). hello@playchess.tech is the default (it
// forwards to the owner, like every address on playchess.tech and shatranj.tech); a deployment names another with
// NEXT_PUBLIC_SUPPORT_INBOX (public: it is shown on pages; inlined at build).
export const SUPPORT_INBOX: string = process.env.NEXT_PUBLIC_SUPPORT_INBOX?.trim() || "hello@playchess.tech";
