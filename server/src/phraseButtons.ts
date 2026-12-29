import { owner } from './adminAccess';
import { learnablePhrase, phraseSuggestions } from './stopWords';
import { removePhrase, savePhrase } from './phraseDictionary';

type CallBot = (method: string, body: any, signal?: AbortSignal) => Promise<any>;
const cancel = { text: 'Отмена', callback_data: 'phrase:cancel' };
const marker = '\n\n📝 ';

export function phraseRow(id: number, quote: string) {
  if (id !== owner() || !phraseSuggestions(quote).length) return [];
  return [[{ text: '🧠 Запомнить безопасную фразу', callback_data: 'phrase:pick' }]];
}

// Предпросмотр остаётся в личном чате владельца. В callback только номер варианта,
// а точный текст берём с кнопки бота, которую видел владелец.
export async function handlePhraseButton(q: any, bot: CallBot): Promise<boolean> {
  const data = String(q.data || '');
  if (!data.startsWith('phrase:')) return false;
  const message = q.message;
  const id = owner();
  const answer = (text: string) => bot('answerCallbackQuery', { callback_query_id: q.id, text });
  const button = message?.reply_markup?.inline_keyboard?.flat().find((b: any) => b.callback_data === data);
  if (!id || id !== q.from?.id || message?.chat?.type !== 'private' || message.chat.id !== id || !button) {
    await answer('Кнопка недоступна');
    return true;
  }
  const update = async (text: string, rows: {text:string; callback_data:string}[][] = []) => {
    const result = await bot('editMessageText', {
      chat_id: id, message_id: message.message_id, text, reply_markup: { inline_keyboard: rows }
    });
    if (!result?.ok) throw new Error('Не удалось показать шаг подтверждения');
  };
  const text = String(message.text || '');
  try {
    if (data === 'phrase:pick') {
      const start = text.indexOf(marker);
      const quote = start < 0 ? '' : text.slice(start + marker.length, text.lastIndexOf('\n\n'));
      const choices = phraseSuggestions(quote);
      if (!choices.length) {
        await answer('Нет подходящего короткого сочетания');
        return true;
      }
      const result = await bot('sendMessage', {
        chat_id: id,
        text: 'Выбери фразу для предварительного просмотра. Не выбирай имена, контакты и личные подробности. Исходное сообщение останется без изменений.',
        reply_markup: { inline_keyboard: [
          ...choices.map((phrase, i) => [{ text: phrase, callback_data: 'phrase:choose:' + i }]), [cancel]
        ] }
      });
      await answer(result?.ok ? 'Выбери сочетание ниже' : 'Не удалось показать варианты. Попробуй ещё раз');
    } else if (data === 'phrase:cancel') {
      await update('Исключение не добавлено.');
      await answer('Отменено');
    } else if (/^phrase:choose:\d$/.test(data) && learnablePhrase(button.text)) {
      await update('«' + button.text + '»\n\nДобавить исключение для всех пользователей? Сработает только эта фраза, с любым регистром букв. Другие слова по-прежнему проверяются. Уже отклонённое сообщение не отправится.', [
        [{ text: 'Сохранить исключение', callback_data: 'phrase:save' }], [cancel]
      ]);
      await answer('Проверь точную фразу');
    } else if (data === 'phrase:save') {
      const phrase = text.match(/^«([а-я ]+)»\n/)?.[1] || '';
      if (!learnablePhrase(phrase)) {
        await answer('Это исключение больше недоступно');
        return true;
      }
      const key = await savePhrase(phrase);
      await update('В словаре ГУЛЯЙ! теперь есть «' + phrase + '».', [
        [{ text: 'Убрать из словаря', callback_data: 'phrase:remove:' + key }]
      ]);
      await answer('Сохранено');
    } else if (/^phrase:remove:[a-f0-9]{24}$/.test(data)) {
      await removePhrase(data.split(':')[2]);
      await update('Исключение удалено. Снова действуют обычные правила.');
      await answer('Удалено');
    } else {
      await answer('Этот вариант больше недоступен');
    }
  } catch {
    await answer('Не удалось подтвердить результат. Попробуй ещё раз');
  }
  return true;
}
