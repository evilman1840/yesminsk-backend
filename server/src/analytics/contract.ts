/** Shared allowlist. No free text, DOM content, URLs, or questionnaire answers. Entity IDs are limited to designated meetup events. */
export const SCREENS = ['map','people','meetups','places','news','games','profile','registration'] as const;
export type AnalyticsScreen = typeof SCREENS[number];
export const NOTICE_KINDS = ['bot','username','meetup','create','wish','poll','author','serial','buddy','profile','pin','nearby','safety'] as const;
export type AnalyticsNotice = typeof NOTICE_KINDS[number];
export const DONATION_SOURCES = ["map", "profile", "menu", "news", "badges", "poll", "direct_chat", "meetup_chat", "bot_menu", "bot_week1", "bot_week3", "meetup_feedback", "host_summary", "channel_report"] as const;
export type DonationSource = typeof DONATION_SOURCES[number];
export const DONATION_METHODS = ['card','erip','phone','stars'] as const;
export type AnalyticsDonationMethod = typeof DONATION_METHODS[number];
export const CHAT_DONATE_VARIANTS = ['inline_sheet','docked_sheet'] as const;
export type AnalyticsChatDonateVariant = typeof CHAT_DONATE_VARIANTS[number];
export const CHAT_DONATE_KINDS = ['direct','meetup'] as const;
export type AnalyticsChatDonateKind = typeof CHAT_DONATE_KINDS[number];
export const PARTNER_IDS = ['balkon','park067','remarka','tori','embassy','starball','bucik','happy'] as const;
export type AnalyticsPartnerId = typeof PARTNER_IDS[number];
export const PARTNER_LINK_KINDS = ['map','instagram','threads','website'] as const;
export type AnalyticsPartnerLinkKind = typeof PARTNER_LINK_KINDS[number];
export const ISKRA_MODES = ['intro','tip'] as const;
export type AnalyticsIskraMode = typeof ISKRA_MODES[number];
export const ISKRA_ACTIONS = ['open_chat','open_waves','open_questionnaire','open_filters','open_events','open_people','open_games','open_profile','open_wishes','open_places','open_share'] as const;
export type AnalyticsIskraAction = typeof ISKRA_ACTIONS[number];
export const ISKRA_SOURCES = ['intro','sonnet','fallback'] as const;
export type AnalyticsIskraSource = typeof ISKRA_SOURCES[number];
export const NAVIGATION_LABELS = {
  nav_menu: 'Меню и уведомления',
  nav_avatar: 'Аватарка профиля',
  menu_for_you: 'Меню · Подобрано для тебя',
  menu_likes: 'Меню · Передали привет',
  menu_matches: 'Меню · На связи и чаты',
  menu_news: 'Меню · Новости',
  menu_my_events: 'Меню · Мои сходки',
  menu_authors: 'Меню · Мои авторы',
  menu_wishes: 'Меню · Мои желания',
  menu_hosts: 'Меню · Организаторы месяца',
  menu_discounts: 'Меню · Скидки для своих',
  menu_places: 'Меню · Места',
  menu_donate: 'Меню · Поддержать проект',
  account_edit: 'Профиль · Анкета и фото',
  account_interests: 'Профиль · Интересы и бюджет',
  account_comfort: 'Профиль · С кем комфортно',
  account_status: 'Профиль · Редактор статуса',
} as const;
export type NavigationElement = keyof typeof NAVIGATION_LABELS;
export const ELEMENTS = [
  ...(Object.keys(NAVIGATION_LABELS) as NavigationElement[]),
  'nav_map','nav_people','nav_meetups','nav_places','nav_news','nav_games','nav_profile',
  'people_filters','people_want_now','people_want_now_filters','meetup_create','meetup_join','person_wave','chat_open',
  'profile_save','profile_questionnaire','profile_help','profile_donate',
  'invite_continue','invite_later','map_donate','map_locate','donation_checkout','place_save','wish_create'
] as const;
export type AnalyticsElement = typeof ELEMENTS[number];
export const CLIENT_EVENTS = [
  'gulyai_screen_viewed','gulyai_screen_active','gulyai_element_seen','gulyai_element_clicked',
  'gulyai_inbox_viewed','gulyai_inbox_card_seen','gulyai_inbox_profile_opened',
  'gulyai_person_opened','gulyai_meetup_opened','gulyai_place_opened','gulyai_filters_opened','gulyai_filters_applied',
  'gulyai_questionnaire_started','gulyai_profile_invite_shown','gulyai_profile_invite_later','gulyai_profile_invite_continue',
  'gulyai_donation_feedback_opened','gulyai_donation_feedback_sent','gulyai_donation_badge_claimed',
  'gulyai_donation_opened','gulyai_donation_checkout','gulyai_chat_opened',
  'gulyai_donation_methods_opened','gulyai_donation_details_clicked','gulyai_donation_self_reported',
  'gulyai_map_live_status_clicked',
  'gulyai_notice_seen','gulyai_notice_clicked','gulyai_notice_dismissed',
  'gulyai_chat_donate_shown','gulyai_chat_donate_opened','gulyai_chat_donate_later',
  'gulyai_chat_donate_checkout','gulyai_chat_donate_done',
  'gulyai_partner_opened','gulyai_partner_coupon_opened','gulyai_partner_link_clicked',
  'gulyai_iskra_shown','gulyai_iskra_step_next','gulyai_iskra_action_clicked',
  'gulyai_iskra_dismissed','gulyai_iskra_summoned','gulyai_iskra_refreshed',
  'gulyai_invite_opened','gulyai_invite_threads_clicked','gulyai_invite_postcard_sent',
  'gulyai_invite_link_copied','gulyai_invite_telegram_clicked','gulyai_invite_hint_seen',
  'gulyai_map_locate_gps_ok','gulyai_map_locate_gps_denied','gulyai_map_locate_manual'
] as const;
export const INVITATION_CARDS = ['note','own','coffee','cinema'] as const;
export const PLUS_TEST_EVENTS = [
  'gulyai_plus_test_fit_open',
  'gulyai_plus_test_fit_linen',
  'gulyai_plus_test_fit_tram',
  'gulyai_plus_test_fit_seal',
  'gulyai_plus_test_fit_compare',
  'gulyai_plus_test_fit_apply',
  'gulyai_plus_test_fit_badge',
  'gulyai_plus_test_club_interest',
  'gulyai_plus_test_story_open',
  'gulyai_plus_test_story_style',
  'gulyai_plus_test_story_anya',
  'gulyai_plus_test_story_company',
  'gulyai_plus_test_story_4',
  'gulyai_plus_test_story_boost',
  'gulyai_plus_test_story_action',
  'gulyai_plus_test_hub_open',
  'gulyai_plus_test_boost_activate',
  'gulyai_plus_test_plus_intent',
  'gulyai_plus_test_club_intent',
  'gulyai_plus_test_intent_cancel',
  'gulyai_plus_test_wish_offer_seen',
  'gulyai_plus_test_wish_intent_selected',
  'gulyai_plus_test_wish_created',
  'gulyai_plus_test_wish_host_seen',
  'gulyai_plus_test_wish_host_opened',
  'gulyai_plus_test_wish_host_created',
  'gulyai_plus_test_wish_card_seen',
  'gulyai_plus_test_wish_card_opened',
  'gulyai_plus_test_wish_joined',
  'gulyai_plus_test_wish_cancelled',
  'gulyai_plus_test_wish_attended',
  'gulyai_plus_test_anya_requested',
  'gulyai_plus_test_anya_shown',
  'gulyai_plus_test_anya_empty',
  'gulyai_plus_test_anya_error',
  'gulyai_plus_test_anya_opened',
  'gulyai_plus_test_anya_corrected',
  'gulyai_plus_test_anya_opener',
  'gulyai_plus_test_anya_want',
  'gulyai_plus_test_search_applied',
  'gulyai_plus_test_search_opened',
  'gulyai_plus_test_anya_wave',
  'gulyai_plus_test_anya_mutual',
  'gulyai_plus_test_boost_seen',
  'gulyai_plus_test_club_chat',
  'gulyai_plus_test_club_cancel',
  'gulyai_plus_test_story_close',
] as const;
export const SERVER_EVENTS = [
  ...PLUS_TEST_EVENTS,
  'gulyai_city_search_used','gulyai_frequent_cities_saved','gulyai_cross_city_wave_sent',
  'gulyai_invitation_seen','gulyai_invitation_clicked','gulyai_invitation_form_opened','gulyai_invitation_created',
  'gulyai_donation_message_sent','gulyai_donation_stars_paid','gulyai_donation_opted_out',
  'gulyai_profile_saved','gulyai_questionnaire_saved','gulyai_questionnaire_completed',
  'gulyai_meetup_created','gulyai_meetup_signup_saved','gulyai_meetup_joined','gulyai_meetup_join_requested','gulyai_wave_sent','gulyai_connection_created',
  'gulyai_place_saved','gulyai_meetup_form_opened','gulyai_meetup_form_template','gulyai_meetup_form_published','gulyai_meetup_form_closed','gulyai_meetup_form_error',
  'gulyai_direct_chat_opened','gulyai_direct_chat_first_message','gulyai_direct_chat_dialog_started',
  'gulyai_direct_chat_dialog_participant',
  'gulyai_plus_assigned','gulyai_plus_new_connection','gulyai_plus_new_dialog',
  'gulyai_for_you_liked','gulyai_for_you_hidden','gulyai_for_you_undo','gulyai_for_you_more',
  'gulyai_iskra_tip_generated','gulyai_want_now_enabled','gulyai_want_now_disabled'
] as const;
export type ClientEventName = typeof CLIENT_EVENTS[number];
export type ServerEventName = typeof SERVER_EVENTS[number];
export interface AnalyticsProperties {
  experiment?: 'plus_aa_v1';
  variant?: 'a' | 'b';
  search_scope?: 'all' | 'selected';
  invitation_card?: typeof INVITATION_CARDS[number];
  navigation_layout?: 'drawer_v1';
  has_badge?: boolean;
  screen?: AnalyticsScreen;
  element?: AnalyticsElement;
  meetup_id?: string;
  active_ms?: number;
  filters_count?: number;
  answered_count?: number;
  completed?: boolean;
  notice_kind?: AnalyticsNotice;
  notice_placement?: 'bottom' | 'help';
  entry_point?: 'bottom_notice';
  donation_source?: DonationSource;
  donation_method?: AnalyticsDonationMethod;
  chat_donate_variant?: AnalyticsChatDonateVariant;
  chat_donate_kind?: AnalyticsChatDonateKind;
  donation_rub?: number;
  partner_id?: AnalyticsPartnerId;
  partner_link_kind?: AnalyticsPartnerLinkKind;
  iskra_mode?: AnalyticsIskraMode;
  iskra_action?: AnalyticsIskraAction;
  iskra_source?: AnalyticsIskraSource;
  iskra_step?: number;
}
export interface ClientAnalyticsEvent { id: string; event: ClientEventName; session_id: string; at: number; properties: AnalyticsProperties; }
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const SCREEN_LABELS: Record<AnalyticsScreen,string> = {map:'Карта',people:'Люди',meetups:'Сходки',places:'Места',news:'Новости',games:'Игры',profile:'Я',registration:'Регистрация'};
export const PARTNER_LABELS: Record<AnalyticsPartnerId,string> = {balkon:'Кофейня Балкон',park067:'Парк 0,67',remarka:'Кофейня Remarka',tori:'ТОРИ Фалафель бар',embassy:'Coffee Embassy Захарова',starball:'Бильярд Star Ball',bucik:'Кафэ БУЦІК',happy:'Кофейня Happy Coffee'};
export const ISKRA_ACTION_LABELS: Record<AnalyticsIskraAction,string> = {
  open_chat:'Открыть чат с мэтчем',
  open_waves:'Посмотреть входящие приветы',
  open_questionnaire:'Заполнить подробную анкету',
  open_filters:'Настроить фильтры людей',
  open_events:'Смотреть сходки',
  open_people:'Открыть ленту людей',
  open_games:'Открыть игры',
  open_profile:'Открыть настройки анкеты',
  open_wishes:'Открыть желания «Хочу»',
  open_places:'Посмотреть места со скидками',
  open_share:'Позвать земляков в Threads'
};
export const ELEMENT_LABELS: Record<AnalyticsElement,string> = {
 ...NAVIGATION_LABELS,
 nav_map:'Вкладка Карта',nav_people:'Вкладка Люди',nav_meetups:'Вкладка Сходки',nav_places:'Вкладка Места',nav_news:'Вкладка Новости',nav_games:'Вкладка Игры',nav_profile:'Вкладка Я',
 people_filters:'Фильтры людей',people_want_now:'Молния «Могу сейчас»',people_want_now_filters:'Молния в фильтрах',meetup_create:'Создать сходку',meetup_join:'Записаться на сходку',person_wave:'Отправить привет',chat_open:'Открыть переписку',
 profile_save:'Сохранить анкету',profile_questionnaire:'Подробные вопросы',profile_help:'Как работает приложение',profile_donate:'Поддержать проект',
 invite_continue:'Баннер: дополнить анкету',invite_later:'Баннер: позже',map_donate:'Донат на карте',map_locate:'Где я на карте',
 donation_checkout:'Перейти к оплате',place_save:'Сохранить место',wish_create:'Создать желание'
};
