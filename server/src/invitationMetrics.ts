import type { Express, Response } from 'express';
import { Schema, model } from 'mongoose';
import { captureAnalytics } from './analytics';
import { INVITATION_CARDS, UUID } from './analytics/contract';
import { rateLimit } from './middleware/security';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';

type Card = typeof INVITATION_CARDS[number];
type Origin = { card: Card; screen: 'people' | 'meetups'; flow: string };
type Step = 'seen' | 'clicked' | 'form_opened' | 'created';
type Metric = Origin & { telegramId: number; step: Step; createdAt: Date; meetupId?: string };

const schema = new Schema<Metric>({
  telegramId: {type: Number, required: true},
  flow: {type: String, required: true},
  screen: {type: String, enum: ['people','meetups'], required: true},
  card: {type: String, enum: INVITATION_CARDS, required: true},
  step: {type: String, enum: ['seen','clicked','form_opened','created'], required: true},
  meetupId: String,
  createdAt: {type: Date, default: Date.now, expires: 180 * 86400}
});
schema.index({telegramId: 1, flow: 1, card: 1, screen: 1, step: 1, meetupId: 1}, {unique: true});
export const InvitationMetric = model<Metric>('InvitationMetric', schema);

export function readOrigin(raw: unknown): Origin | null {
  if (!raw || typeof raw !== 'object') return null;
  const { card, screen, flow } = raw as Partial<Origin>;
  if (!card || !INVITATION_CARDS.includes(card) || (screen !== 'people' && screen !== 'meetups')
      || typeof flow !== 'string' || !UUID.test(flow)) return null;
  return {card, screen, flow};
}

async function record(telegramId: number, origin: Origin, step: Step, meetupId?: string) {
  const key = {telegramId, ...origin, step, ...(meetupId ? {meetupId} : {})};
  const result = await InvitationMetric.updateOne(key, { $setOnInsert: {createdAt: new Date()} }, {upsert:true});
  if (result.upsertedCount) {
    captureAnalytics(telegramId, `gulyai_invitation_${step}`, {screen: origin.screen, invitation_card: origin.card});
  }
}

// Вызывается только после сохранения сходки и проверки модерации.
export function recordInvitationCreated(id: number, raw: unknown, meetupId: string) {
  const origin = readOrigin(raw);
  if (origin) void record(id, origin, 'created', meetupId).catch(() => console.warn('Не записана статистика приглашения'));
}

export function setupInvitationMetrics(app: Express) {
  app.post('/api/metrics/invitations', telegramAuthMiddleware as any,
    rateLimit({name:'invitations',windowMs:60000,max:120}), async (req: AuthenticatedRequest, res: Response) => {
      const origin = readOrigin(req.body);
      const step: unknown = req.body?.step;
      if (!origin || (step !== 'seen' && step !== 'clicked' && step !== 'form_opened')) return res.sendStatus(400);
      try {
        await record(req.telegramUser!.id, origin, step);
        return res.sendStatus(204);
      } catch {
        return res.sendStatus(500);
      }
    });
}

type Row = { _id: Pick<Metric,'telegramId'|'screen'|'card'|'step'>; n: number };

export function invitationLines(rows: Row[]) {
  const lines = ['📝 <b>Приглашения в лентах за 30 дней</b>',
    'Люди: увидели → нажали → открыли форму → создали. В конце число сходок.'];
  function line(label: string, card: Card, screen?: Origin['screen']) {
    const group = rows.filter(r => r._id.card === card && (!screen || r._id.screen === screen));
    const users = (step: Step) => new Set(group.filter(r => r._id.step === step).map(r => r._id.telegramId));
    const taps = users('clicked');
    const authors = users('created');
    const converted = [...authors].filter(id => taps.has(id)).length;
    const pct = taps.size ? ` (${Math.round(1000 * converted / taps.size) / 10}%)` : '';
    const events = group.reduce((sum,r) => sum + (r._id.step === 'created' ? r.n : 0), 0);
    lines.push(`${label}: ${users('seen').size} → ${taps.size} → ${users('form_opened').size} → ${authors.size}${pct} · сходок ${events}`);
  }
  line('Записки', 'note');
  line('  ↳ Сходки', 'note', 'meetups');
  line('  ↳ Люди', 'note', 'people');
  line('Своя идея', 'own');
  line('Кофе', 'coffee');
  line('Кино', 'cinema');
  lines.push('Процент от нажавших. Для кофе и кино считаем «Предложить встречу».');
  return lines;
}

export async function invitationStats(since: Date) {
  const rows = await InvitationMetric.aggregate<Row>([
    {$match: {createdAt: {$gte: since}}},
    {$group: {_id: {telegramId:'$telegramId', screen:'$screen', card:'$card', step:'$step'}, n: {$sum:1}}}
  ]);
  return invitationLines(rows);
}
