import { INVITATION_CARDS, AnalyticsProperties, CHAT_DONATE_KINDS, CHAT_DONATE_VARIANTS, ClientAnalyticsEvent, CLIENT_EVENTS, DONATION_METHODS, DONATION_SOURCES, ELEMENTS, ISKRA_ACTIONS, ISKRA_MODES, ISKRA_SOURCES, PARTNER_IDS, PARTNER_LINK_KINDS, SCREENS, UUID, NOTICE_KINDS } from './contract';
import { LEGAL_VERSION } from '../legalVersion';
export function analyticsAllowed(configured: boolean, user: { hasAgreedToRules?: boolean; legalVersion?: string; isBanned?: boolean } | null, excluded: boolean): boolean {
  return Boolean(configured && !excluded && user?.hasAgreedToRules && !user.isBanned && user.legalVersion === LEGAL_VERSION);
}
export function cleanProperties(value: unknown, event?: string): AnalyticsProperties {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  if (event?.startsWith('gulyai_direct_chat_dialog_')) return {};
  if (event?.startsWith('gulyai_plus_')) {
    return raw.experiment === 'plus_aa_v1' && (raw.variant === 'a' || raw.variant === 'b')
      ? { experiment: raw.experiment, variant: raw.variant } : {};
  }
  if (event === 'gulyai_city_search_used') {
    return raw.search_scope === 'all' || raw.search_scope === 'selected' ? { search_scope: raw.search_scope } : {};
  }
  if (event === 'gulyai_frequent_cities_saved' || event === 'gulyai_cross_city_wave_sent') return {};
  const output: AnalyticsProperties = {};
  if (event?.startsWith('gulyai_inbox_')) {
    if (raw.screen === 'people') output.screen = 'people';
    if (raw.navigation_layout === 'drawer_v1') output.navigation_layout = 'drawer_v1';
    return output;
  }
  if (event?.startsWith('gulyai_invitation_')) {
    const card = INVITATION_CARDS.find(value => value === raw.invitation_card);
    if (card) output.invitation_card = card;
    if (raw.screen === 'people' || raw.screen === 'meetups') output.screen = raw.screen;
    return output;
  }
  if (raw.navigation_layout === 'drawer_v1') output.navigation_layout = raw.navigation_layout;
  if (typeof raw.has_badge === 'boolean') output.has_badge = raw.has_badge;
  if (SCREENS.includes(raw.screen as any)) output.screen = raw.screen as any;
  if (ELEMENTS.includes(raw.element as any)) output.element = raw.element as any;
  const iskraMode = ISKRA_MODES.find(m => m === raw.iskra_mode);
  if (iskraMode) output.iskra_mode = iskraMode;
  const iskraAction = ISKRA_ACTIONS.find(a => a === raw.iskra_action);
  if (iskraAction) output.iskra_action = iskraAction;
  const iskraSource = ISKRA_SOURCES.find(s => s === raw.iskra_source);
  if (iskraSource) output.iskra_source = iskraSource;
  if (typeof raw.iskra_step === 'number' && Number.isFinite(raw.iskra_step) && raw.iskra_step >= 0 && raw.iskra_step <= 3) {
    output.iskra_step = Math.floor(raw.iskra_step);
  }
  const allowsMeetupId = event === 'gulyai_meetup_opened' || event === 'gulyai_meetup_joined' ||
    (event === 'gulyai_element_clicked' && output.element === 'meetup_join') ||
    (event === 'gulyai_iskra_action_clicked' && output.iskra_action === 'open_events');
  if (allowsMeetupId && typeof raw.meetup_id === 'string' && raw.meetup_id.length === 24 && /^[a-f0-9]+$/i.test(raw.meetup_id)) {
    output.meetup_id = raw.meetup_id.toLowerCase();
  }
  for (const [key, max] of [['active_ms',120000],['filters_count',20],['answered_count',8]] as const) {
    const n = raw[key]; if (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= max) output[key] = Math.floor(n);
  }
  if (typeof raw.completed === 'boolean') output.completed = raw.completed;
  if (NOTICE_KINDS.includes(raw.notice_kind as any)) output.notice_kind = raw.notice_kind as any;
  if (raw.notice_placement === 'bottom' || raw.notice_placement === 'help') output.notice_placement = raw.notice_placement;
  if (raw.entry_point === 'bottom_notice') output.entry_point = raw.entry_point;
  const source = DONATION_SOURCES.find(source => source === raw.donation_source);
  if (source) output.donation_source = source;
  const method = DONATION_METHODS.find(method => method === raw.donation_method);
  if (method) output.donation_method = method;
  const cdVariant = CHAT_DONATE_VARIANTS.find(v => v === raw.chat_donate_variant);
  if (cdVariant) output.chat_donate_variant = cdVariant;
  const cdKind = CHAT_DONATE_KINDS.find(k => k === raw.chat_donate_kind);
  if (cdKind) output.chat_donate_kind = cdKind;
  if (typeof raw.donation_rub === 'number' && Number.isFinite(raw.donation_rub) && raw.donation_rub >= 0 && raw.donation_rub <= 1000) {
    output.donation_rub = Math.floor(raw.donation_rub);
  }
  const partnerId = PARTNER_IDS.find(id => id === raw.partner_id);
  if (partnerId) output.partner_id = partnerId;
  const partnerLink = PARTNER_LINK_KINDS.find(k => k === raw.partner_link_kind);
  if (partnerLink) output.partner_link_kind = partnerLink;
  return output;
}
export function cleanClientBatch(input: unknown, now = Date.now()): ClientAnalyticsEvent[] {
  if (!Array.isArray(input) || !input.length || input.length > 40) throw new Error('Invalid batch');
  const seen = new Set<string>();
  return input.map(raw => {
    if (!raw || typeof raw !== 'object' || !UUID.test(raw.id) || !UUID.test(raw.session_id) || !CLIENT_EVENTS.includes(raw.event) || typeof raw.at !== 'number' || !Number.isFinite(raw.at) || raw.at > now + 60000 || raw.at < now - 3600000) throw new Error('Invalid event');
    const properties = cleanProperties(raw.properties, raw.event);
    if (!properties.screen) throw new Error('Missing screen');
    if (['gulyai_notice_seen','gulyai_notice_clicked','gulyai_notice_dismissed'].includes(raw.event) &&
      (!properties.notice_kind || !properties.notice_placement)) throw new Error('Missing notice category');
    if (raw.event === 'gulyai_screen_active' && (!properties.active_ms || properties.active_ms > 120000)) throw new Error('Invalid duration');
    if (['gulyai_element_seen','gulyai_element_clicked'].includes(raw.event) && !properties.element) throw new Error('Missing element');
    if (['gulyai_partner_opened','gulyai_partner_coupon_opened','gulyai_partner_link_clicked'].includes(raw.event) && !properties.partner_id) throw new Error('Missing partner');
    if (raw.event === 'gulyai_partner_link_clicked' && !properties.partner_link_kind) throw new Error('Missing partner link kind');
    if (['gulyai_iskra_shown','gulyai_iskra_dismissed','gulyai_iskra_summoned'].includes(raw.event) && !properties.iskra_mode) throw new Error('Missing iskra mode');
    if (raw.event === 'gulyai_iskra_step_next' && typeof properties.iskra_step !== 'number') throw new Error('Missing iskra step');
    if (raw.event === 'gulyai_iskra_action_clicked' && (!properties.iskra_mode || !properties.iskra_action)) throw new Error('Missing iskra action');
    if (seen.has(raw.id)) return null; seen.add(raw.id);
    // The caller cannot add a distinct_id, IP, user profile properties, or server-only success events.
    return { id: raw.id, event: raw.event, session_id: raw.session_id, at: raw.at, properties };
  }).filter(Boolean) as ClientAnalyticsEvent[];
}
