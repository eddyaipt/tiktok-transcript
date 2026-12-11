// The words the site's own code writes, in every language the site serves.
//
// Page copy lives in content/*.json. Everything else a visitor reads comes
// from here: a tool's labels, buttons, placeholders, progress and result
// states, error messages and their fixes, aria-labels, the header's and the
// footer's own words. A component never writes a sentence inline.
//
// How a page uses it: the page (a server component) knows its language
// (the resolved locale's code, or siteConfig.language) and passes
// `uiStringsFor(language)` to its "use client" tool as a prop; the tool
// renders `t.someKey`. This module imports nothing, so a client component
// that does import it ships only these strings, never lib/site-config.json.
// A new language is then a data change: add its entry below and its pages
// under /{code}/, and no component changes.
//
// The site's to write and extend: the starter ships it empty.

/** Every string the site's code uses, in the primary language. */
const primary = {
  urlLabel: "Paste a public TikTok link",
  urlPlaceholder: "https://www.tiktok.com/@name/video/123",
  chooseFile: "Choose file",
  fileHint: "Add the saved video, or drop it here",
  addFileFirst: "Add the saved video",
  transcribe: "Transcribe this link",
  working: "Reading speech",
  progress: "Reading speech from the saved clip",
  invalidUrl: "Paste a public TikTok link. That address was not accepted. Use a public tiktok.com, vm.tiktok.com, or vt.tiktok.com video URL.",
  readFailed: "Could not read that file as audio. Choose a saved audio or video file and try again.",
  noSpeech: "Link accepted, but no speech-level audio was detected in that file.",
  cloudOff: "Cloud transcription is not available yet. Turn the switch off to run on this device.",
  waitTitle: "This free run is slower than the cloud path.",
  freeLane: "Free, on your device",
  paidLane: "Creator, in the cloud",
  hideWait: "Hide",
  seePlans: "Get Creator — $9/month",
  planTerms: "Entry offer: Get Creator — $9/month. Then $9/mo. Cancel anytime.",
  resultTitle: "Keep the timestamps. Skip the wait next time.",
  bulletCloud: "Cloud transcription for longer clips",
  bulletMinutes: "600 minutes a month on Creator",
  bulletKeep: "Optional 7-day keep to improve quality",
  freeStill: "Your free transcript stays on this device.",
  cloudSignIn: "Sign in to send this clip to the cloud.",
  cloudSending: "Sending the link",
  cloudSwitch: "Send this clip to the cloud",
  copied: "Copied",
  downloadTxt: "Download TXT",
  downloadSrt: "Download SRT",
  downloadVtt: "Download VTT",
  copy: "Copy text",
  reset: "Transcribe another",
  play: "Play",
  pause: "Pause",
  seek: "Seek in the clip",
  done: "Done. Check names and numbers before you publish.",
  toolPasteLink: "Paste a public TikTok link",
  toolLinkHint: "tiktok.com, vm.tiktok.com, or vt.tiktok.com",
  toolAddFile: "Add the saved video",
  toolChooseFile: "Choose file",
  toolCloudLabel: "Send this clip to the cloud",
  toolNeedFile: "Add the saved video",
  toolNeedLink: "Paste a public TikTok link",
  toolTranscribe: "Transcribe this link",
  toolWorking: "Reading speech",
  toolEmpty: "Nothing yet",
  toolProgress: "Reading speech from the saved clip",
  toolStageDecode: "Reading the clip",
  toolStageModel: "Loading the speech model",
  toolStageWords: "Writing timestamped lines",
  toolErrorLink: "Paste a public TikTok link. That address was not accepted. Use a public tiktok.com, vm.tiktok.com, or vt.tiktok.com video URL.",
  toolErrorRead: "Could not read that file as audio. Choose a saved audio or video file and try again.",
  toolErrorSilent: "Link accepted, but no speech-level audio was detected in that file.",
  toolErrorModel: "The speech model did not load. Check the connection and try again.",
  toolErrorCloud: "Cloud transcription is not available yet. Turn the switch off to run on this device.",
  toolErrorEmpty: "Paste a public TikTok link.",
  toolCopy: "Copy text",
  toolCopied: "Copied",
  toolDownloadTxt: "Download TXT",
  toolDownloadSrt: "Download SRT",
  toolDownloadVtt: "Download VTT",
  toolAgain: "Transcribe another",
  toolPlay: "Play",
  toolPause: "Pause",
  toolSeek: "Seek in the clip",
  toolNow: "Now playing",
  toolLineCount: "lines",
  toolDraft: "Machine draft. Check names and numbers before you publish.",
  toolOnDevice: "Free path stays on this device. The file is not uploaded.",
  trySample: "Try a sample clip",
  navOpen: "Open menu",
  navClose: "Close menu",
  skip: "Skip to content",
  contactEmail: "Email",
  contactMessage: "Message",
  contactSend: "Send",
  contactSending: "Sending",
  contactStored: "Stored. The owner can read it.",
  contactFailed: "Not stored. Try again.",
  billingToggle: "Billing period",
  monthly: "Monthly",
  yearly: "Yearly",
} satisfies Record<string, string>;

export type UiStringKey = keyof typeof primary;
export type UiStrings = Record<UiStringKey, string>;

/** Each secondary language, keyed by its locale code ("es", "pt"). Written
 * for that market, not translated word for word: its examples, units and
 * genres are the ones its visitors know. A key left out shows the primary
 * text, which QA reports on that locale's pages. */
const translations: Record<string, Partial<UiStrings>> = {
};

/** The strings of one language, the primary text filling any key it lacks. */
export function uiStringsFor(language: string): UiStrings {
  const code = (language || "").trim().toLowerCase();
  const own = translations[code] ?? translations[code.split("-")[0]] ?? {};
  return { ...primary, ...own } as UiStrings;
}

/** Fill "{name}" slots: formatMessage(t.toolErrorTooLarge, { limit: "50 MB" }). */
export function formatMessage(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (slot, name: string) => (name in values ? String(values[name]) : slot));
}

/** A number as this language writes it (1,234.5 or 1.234,5). */
export function formatNumber(value: number, language: string, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(language || "en", options).format(value);
}

/** A price in its own currency, as this language writes it (R$ 29,90, 9,99 €). */
export function formatPrice(amount: number, currency: string, language: string): string {
  return new Intl.NumberFormat(language || "en", { style: "currency", currency }).format(amount);
}
