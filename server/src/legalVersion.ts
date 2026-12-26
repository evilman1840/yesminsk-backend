export const LEGAL_VERSION = '2026-12-26';

// Two independent mandatory choices, saved together only after both are confirmed.
export function legalAcceptance(body: {termsAccepted?:unknown; privacyAccepted?:unknown} | null | undefined, version: unknown) {
  if (version !== LEGAL_VERSION || body?.termsAccepted !== true || body?.privacyAccepted !== true) return null;
  return { legalVersion: LEGAL_VERSION, termsAcceptedVersion: LEGAL_VERSION,
    privacyAcceptedVersion: LEGAL_VERSION, legalAcceptedAt: new Date() };
}
