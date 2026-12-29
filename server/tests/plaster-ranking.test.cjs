const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assessPlaster, orderForFeed, scoreUser, SHOWCASE_FULL_PLASTER_COUNT } = require('../dist/peopleRanking');

const NOW = Date.UTC(2026, 11, 26, 15, 0, 0);

function makePlaster({ tabs = 3, hiddenByOwner = false, interview = false } = {}) {
  return {
    plasterPhrase: 'Люблю тёплые прогулки и живые разговоры',
    hiddenByOwner,
    interviewCompletedAt: interview ? new Date(NOW - 3600_000) : undefined,
    vibe: tabs >= 1 ? { title: 'Спокойный ритм', body: 'Кофе и парки', visible: true } : { title: '', body: '', visible: false },
    key: tabs >= 2 ? { title: 'Позови в парк', body: 'Прогулка у воды', visible: true } : { title: '', body: '', visible: false },
    unmasked: tabs >= 3 ? { include: true, title: 'Ценю искренность', visible: true } : { include: false, title: '', visible: true }
  };
}

function makeCtx(seenEntries = []) {
  return {
    viewerId: 999,
    myGoals: new Set(['coffee', 'walk', 'cinema', 'games']),
    myCoords: null,
    sharedPlans: new Map(),
    sameEvent: new Set(),
    likesIn: new Map(),
    seen: new Map(seenEntries),
    dayKey: '2026-12-26',
    plasterOpen: true
  };
}

test('assessPlaster ranks full (interview > auto) > 2-tab partial > 1-tab partial > hidden/none', () => {
  const fullInterview = assessPlaster(makePlaster({ tabs: 3, interview: true }));
  const fullAuto = assessPlaster(makePlaster({ tabs: 3, interview: false }));
  const partial2 = assessPlaster(makePlaster({ tabs: 2 }));
  const partial1 = assessPlaster(makePlaster({ tabs: 1 }));
  const hidden = assessPlaster(makePlaster({ tabs: 3, hiddenByOwner: true }));
  const none = assessPlaster(undefined);

  assert.equal(fullInterview.isFull, true);
  assert.equal(fullAuto.isFull, true);
  assert.equal(partial2.isFull, false);
  assert.equal(partial2.openTabs, 2);
  assert.equal(partial1.openTabs, 1);
  assert.equal(hidden.hasPlaster, false);
  assert.equal(none.hasPlaster, false);

  assert.ok(fullInterview.feedBonus > fullAuto.feedBonus);
  assert.ok(fullAuto.feedBonus > partial2.feedBonus);
  assert.ok(partial2.feedBonus > partial1.feedBonus);
  assert.ok(partial1.feedBonus > hidden.feedBonus);
  assert.equal(hidden.feedBonus, 0);
});

test('hybrid orderForFeed puts 5 fresh full plasters first, keeps super-matched card at #6, and demotes recently viewed & quiet users', () => {
  const ctx = makeCtx([
    // Пользователь №90 с полным пластырем уже просмотрен час назад — не должен застревать в витрине
    [90, { count: 1, at: NOW - 3600_000 }]
  ]);

  const candidates = [
    // Сильное совпадение без пластыря (4 общих интереса + молния «Могу сейчас» = 12 + 8 = 20+ очков)
    {
      telegramId: 1,
      goals: ['coffee', 'walk', 'cinema', 'games'],
      availableUntil: new Date(NOW + 3600_000)
    },
    // Неполный пластырь (2 закладки)
    {
      telegramId: 2,
      goals: ['coffee'],
      anyaPlaster: makePlaster({ tabs: 2 })
    },
    // Тихий спамер с полным пластырем — не должен попасть в витрину топ-5
    {
      telegramId: 80,
      goals: ['coffee', 'walk'],
      anyaPlaster: makePlaster({ tabs: 3, interview: true }),
      _quiet: true
    },
    // Уже просмотренный полный пластырь
    {
      telegramId: 90,
      goals: ['coffee', 'walk'],
      anyaPlaster: makePlaster({ tabs: 3, interview: true })
    },
    // 6 свежих полных пластырей
    ...[10, 11, 12, 13, 14, 15].map((id, idx) => ({
      telegramId: id,
      goals: idx === 0 ? ['coffee', 'walk'] : [],
      anyaPlaster: makePlaster({ tabs: 3, interview: idx < 3 })
    })),
    // Обычная анкета без пластыря и без общих интересов
    {
      telegramId: 3,
      goals: []
    }
  ];

  const ordered = orderForFeed(
    candidates.map((u) => ({
      u,
      score: scoreUser(u, ctx, undefined, NOW),
      quiet: Boolean(u._quiet)
    })),
    ctx,
    NOW
  ).map((x) => x.u.telegramId);

  assert.equal(SHOWCASE_FULL_PLASTER_COUNT, 5);
  const top5 = ordered.slice(0, 5);
  // Все первые 5 мест — строго свежие не-тихие полные пластыри (из 10..15)
  for (const id of top5) {
    assert.ok([10, 11, 12, 13, 14, 15].includes(id), `Expected fresh full plaster in top 5, got ${id}`);
  }
  // Сразу на 6-м месте (после витрины из 5 карточек) идёт супер-совпадение с молнией (id=1), не теряясь далеко внизу
  assert.equal(ordered[5], 1);
  // Неполный пластырь (id=2) стоит выше пустой анкеты без пластыря (id=3)
  assert.ok(ordered.indexOf(2) < ordered.indexOf(3));
  // Просмотренный полный пластырь (id=90) стоит после всех непросмотренных обычных карточек
  assert.ok(ordered.indexOf(3) < ordered.indexOf(90));
});

function rankedFeed(genders, ctx = makeCtx()) {
  const list = genders.map((gender, i) => ({ u: { gender, telegramId: i }, score: -i }));
  return orderForFeed(list, ctx, NOW).map(x => x.u);
}

test('mixed feed breaks long runs in both directions before pagination, preserving rank within each gender', () => {
  for (const [first, second] of [['male', 'female'], ['female', 'male']]) {
    const genders = [...Array(40).fill(first), ...Array(40).fill(second)];
    const users = rankedFeed(genders);
    for (let i = 3; i < users.length; i++) {
      assert.ok(new Set(users.slice(i - 3, i + 1).map(u => u.gender)).size > 1, 'run ending at ' + i);
    }
    for (const gender of [first, second]) {
      assert.deepEqual(users.filter(u => u.gender === gender).map(u => u.telegramId),
        genders.flatMap((g, i) => g === gender ? [i] : []));
    }
  }
});

test('feed respects single-gender results, unspecified profiles and recent views', () => {
  const genders = Array(20).fill('male');
  assert.deepEqual(rankedFeed(genders).map(u => u.telegramId), genders.map((_, i) => i));
  const ctx = makeCtx([[20, { at: NOW, count: 1 }]]);
  ctx.plasterOpen = false;
  genders[2] = 'not_specified';
  const users = rankedFeed([...genders, 'female', 'female'], ctx);
  assert.equal(users.find(u => u.gender === 'not_specified').telegramId, 2);
  assert.ok(users.slice(0, -1).some(u => u.telegramId === 21));
  assert.equal(users.at(-1).telegramId, 20);
});

test('first page follows all eligible profiles even when recent views and showcase are skewed', () => {
  const genders = [...Array(752).fill('male'), ...Array(1209).fill('female'), ...Array(336).fill('not_specified')];
  const ctx = makeCtx(Array.from({ length: 234 }, (_, i) => [752 + i, { at: NOW, count: 1 }]));
  const list = genders.map((gender, i) => ({
    u: { gender, telegramId: i, anyaPlaster: i < 5 ? makePlaster() : undefined }, score: -i
  }));
  const result = orderForFeed(list, ctx, NOW);
  assert.deepEqual(result.slice(0, 5), list.slice(0, 5));
  const page = result.slice(0, 30);
  assert.deepEqual(['male', 'female', 'not_specified'].map(g => page.filter(x => x.u.gender === g).length), [10, 16, 4]);
  assert.equal(new Set(result).size, list.length);
  assert.equal(result.length, list.length);
  assert.ok(result.slice(-234).every(x => ctx.seen.has(x.u.telegramId)));
});

test('each page carries rounding forward and never promotes quiet profiles', () => {
  const list = Array.from({ length: 301 }, (_, i) => ({
    u: { telegramId: i, gender: i < 100 ? 'male' : i < 260 ? 'female' : 'not_specified' },
    score: -i, quiet: i === 260
  }));
  const result = orderForFeed(list, makeCtx(), NOW);
  assert.equal(result.at(-1), list[260]);
  for (let i = 0; i < 300; i += 30) {
    const page = result.slice(i, i + 30);
    assert.deepEqual(['male', 'female', 'not_specified'].map(g => page.filter(x => x.u.gender === g).length), [10, 16, 4]);
  }
});

test('a group missing from fresh results does not take over the start of recently viewed results', () => {
  const ctx = makeCtx(Array.from({ length: 60 }, (_, i) => [120 + i, { at: NOW, count: 1 }]));
  const genders = [...Array(120).fill('male'), ...Array(30).fill('female'), ...Array(30).fill('male')];
  const users = rankedFeed(genders, ctx);
  assert.ok(users.slice(0, 120).every(u => u.gender === 'male'));
  assert.equal(users.slice(120, 150).filter(u => u.gender === 'female').length, 5);
});
