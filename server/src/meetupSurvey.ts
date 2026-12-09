import { Express, Response } from 'express';
import { model, Schema } from 'mongoose';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { rateLimit } from './middleware/security';
import { isAdmin } from './news';
import { escapeHtml, sendTelegramMessage } from './utils/telegramNotify';

const reasons = {
  format: 'Хочется другого занятия или формата',
  time: 'Не подходит день или время',
  distance: 'Далеко или неудобно добираться',
  price: 'Дорого для меня',
  unclear_price: 'Неясно, сколько всего придётся потратить',
  solo: 'Неловко идти без знакомых',
  unclear_meeting: 'Неясно, кто придёт или как всё будет',
  browsing: 'Пока присматриваюсь',
  other: 'Другая причина'
};

// Telegram проверяется на входе. В записи остаются только ответы и случайный ключ повтора.
const MeetupSurveyAnswer = model('MeetupSurveyAnswer', new Schema({
  _id: { type: String, required: true },
  reasons: { type: [String], required: true },
  suggestion: { type: String, maxlength: 300, default: '' }
}, { versionKey: false }));

export function setupMeetupSurveyRoutes(app: Express) {
  app.post('/api/meetup-survey', telegramAuthMiddleware as any,
    rateLimit({ name: 'опрос о сходках', windowMs: 60_000, max: 15 }),
    async (req: AuthenticatedRequest, res: Response) => {
      const { submissionId, reasonKeys, suggestion = '' } = req.body || {};
      if (typeof submissionId !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submissionId) ||
          !Array.isArray(reasonKeys) || reasonKeys.length < 1 || reasonKeys.length > 2 ||
          new Set(reasonKeys).size !== reasonKeys.length ||
          reasonKeys.some((key) => typeof key !== 'string' || !Object.hasOwn(reasons, key)) ||
          typeof suggestion !== 'string' || suggestion.length > 300) {
        res.status(400).json({ error: 'Выбери одну или две причины. Для идеи есть 300 знаков.' });
        return;
      }
      try {
        await MeetupSurveyAnswer.updateOne({ _id: submissionId }, {
          $setOnInsert: { reasons: reasonKeys, suggestion: suggestion.trim() }
        }, { upsert: true });
        res.sendStatus(204);
      } catch (error) {
        if ((error as { code?: number })?.code === 11000) {
          res.sendStatus(204);
          return;
        }
        res.status(500).json({ error: 'Ответ пока не сохранился. Попробуй ещё раз.' });
      }
    }
  );
}

const PAGE_SIZE = 8;

export async function handleMeetupSurveyCommand(message: any): Promise<boolean> {
  const match = String(message.text || '').trim().match(/^\/meetupsurvey(?:@\w+)?(?:\s+(\d{1,5}))?$/i);
  if (!match) return false;
  if (message.chat?.type !== 'private' || !isAdmin(message.from?.id)) return true;

  const page = Math.max(1, Number(match[1] || 1));
  const ideas = { suggestion: { $ne: '' } };
  try {
    const [total, totals, ideasTotal, suggestions] = await Promise.all([
      MeetupSurveyAnswer.countDocuments(),
      MeetupSurveyAnswer.aggregate<{ _id: string; count: number }>([
        { $unwind: '$reasons' },
        { $group: { _id: '$reasons', count: { $sum: 1 } } }
      ]),
      MeetupSurveyAnswer.countDocuments(ideas),
      MeetupSurveyAnswer.find(ideas, { suggestion: 1 }).sort({ _id: 1 })
        .skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean()
    ]);
    const counts = new Map(totals.map(({ _id, count }) => [_id, count]));
    const summary = Object.entries(reasons).map(([key, label]) => `${label}: ${counts.get(key) || 0}`);
    const pages = Math.max(1, Math.ceil(ideasTotal / PAGE_SIZE));
    const ideaLines = suggestions.map((response) => `• ${escapeHtml(response.suggestion || '')}`);
    const next = page < pages ? `\nСледующие идеи: /meetupsurvey ${page + 1}` : '';
    await sendTelegramMessage(message.chat.id, [
      `<b>Опрос о сходках</b> · ответов: ${total}`,
      ...summary,
      '',
      `<b>Идей: ${ideasTotal}</b> · страница ${page} из ${pages}`,
      ...ideaLines,
      next
    ].join('\n'));
  } catch {
    await sendTelegramMessage(message.chat.id, 'Не получилось собрать ответы. Попробуй ещё раз.');
  }
  return true;
}
