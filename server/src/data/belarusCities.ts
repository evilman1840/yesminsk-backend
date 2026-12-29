import { cities } from '../i18n/cities';
/**
 * Справочник всех городов, райцентров и крупных посёлков/агрогородков Беларуси.
 * Для маленьких деревень, которых нет в быстром списке, работает живой добор по карте Беларуси (geo:<lat>_<lng>).
 */

export type CityKind = 'capital' | 'regional' | 'town' | 'village';

export interface BelarusSettlement {
  slug: string;
  nameBe?: string;
  name: string;
  region: string;       // подпись области / района для поиска
  coords: [number, number]; // [lat, lng]
  kind: CityKind;
  inName?: string;      // предложный падеж: «в Минске», «в Гродно», «в Лиде»
  aliases?: string[];   // белорусские и разговорные варианты для поиска
}

// Границы Беларуси с небольшим запасом по крайним точкам
export function inBelarusBounds(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= 51.24 && lat <= 56.19 && lng >= 23.15 && lng <= 32.82;
}

export const QUICK_CITY_SLUGS = ['minsk', 'gomel', 'grodno', 'brest', 'vitebsk', 'mogilev'] as const;

export const BELARUS_CITIES: BelarusSettlement[] = [
  // Столица и областные центры
  { slug: 'minsk', name: 'Минск', region: 'Минск', coords: [53.9045, 27.5615], kind: 'capital', inName: 'в Минске', aliases: ['мінск', 'minsk'] },
  { slug: 'gomel', name: 'Гомель', region: 'Гомельская обл.', coords: [52.4345, 30.9754], kind: 'regional', inName: 'в Гомеле', aliases: ['гомель', 'homel', 'gomel'] },
  { slug: 'grodno', name: 'Гродно', region: 'Гродненская обл.', coords: [53.6784, 23.8298], kind: 'regional', inName: 'в Гродно', aliases: ['гародня', 'гродна', 'hrodna', 'grodno'] },
  { slug: 'brest', name: 'Брест', region: 'Брестская обл.', coords: [52.0976, 23.7341], kind: 'regional', inName: 'в Бресте', aliases: ['брэст', 'берасце', 'brest'] },
  { slug: 'vitebsk', name: 'Витебск', region: 'Витебская обл.', coords: [55.1904, 30.2049], kind: 'regional', inName: 'в Витебске', aliases: ['віцебск', 'vitebsk'] },
  { slug: 'mogilev', name: 'Могилёв', region: 'Могилёвская обл.', coords: [53.9007, 30.3313], kind: 'regional', inName: 'в Могилёве', aliases: ['магілёў', 'могилев', 'mogilev'] },

  // Крупные города (от ~50 тыс. жителей — можно предложить подвинуть булавку района)
  { slug: 'bobruisk', name: 'Бобруйск', region: 'Могилёвская обл.', coords: [53.1384, 29.2214], kind: 'regional', inName: 'в Бобруйске', aliases: ['бабруйск'] },
  { slug: 'baranovichi', name: 'Барановичи', region: 'Брестская обл.', coords: [53.1327, 26.0139], kind: 'regional', inName: 'в Барановичах', aliases: ['баранавічы'] },
  { slug: 'borisov', name: 'Борисов', region: 'Минская обл.', coords: [54.2279, 28.505], kind: 'regional', inName: 'в Борисове', aliases: ['барысаў'] },
  { slug: 'pinsk', name: 'Пинск', region: 'Брестская обл.', coords: [52.1229, 26.0951], kind: 'regional', inName: 'в Пинске', aliases: ['пінск'] },
  { slug: 'orsha', name: 'Орша', region: 'Витебская обл.', coords: [54.5081, 30.4172], kind: 'regional', inName: 'в Орше', aliases: ['ворша'] },
  { slug: 'mozyr', name: 'Мозырь', region: 'Гомельская обл.', coords: [52.0495, 29.2456], kind: 'regional', inName: 'в Мозыре', aliases: ['мазыр'] },
  { slug: 'soligorsk', name: 'Солигорск', region: 'Минская обл.', coords: [52.7876, 27.5415], kind: 'regional', inName: 'в Солигорске', aliases: ['салігорск'] },
  { slug: 'lida', name: 'Лида', region: 'Гродненская обл.', coords: [53.8839, 25.2997], kind: 'regional', inName: 'в Лиде', aliases: ['ліда'] },
  { slug: 'novopolotsk', name: 'Новополоцк', region: 'Витебская обл.', coords: [55.5318, 28.6417], kind: 'regional', inName: 'в Новополоцке', aliases: ['наваполацк'] },
  { slug: 'molodechno', name: 'Молодечно', region: 'Минская обл.', coords: [54.3167, 26.854], kind: 'regional', inName: 'в Молодечно', aliases: ['маладзечна'] },
  { slug: 'polotsk', name: 'Полоцк', region: 'Витебская обл.', coords: [55.4879, 28.7856], kind: 'regional', inName: 'в Полоцке', aliases: ['полацк'] },
  { slug: 'zhlobin', name: 'Жлобин', region: 'Гомельская обл.', coords: [52.8926, 30.024], kind: 'regional', inName: 'в Жлобине', aliases: ['жлобін'] },
  { slug: 'svetlogorsk', name: 'Светлогорск', region: 'Гомельская обл.', coords: [52.6329, 29.7389], kind: 'regional', inName: 'в Светлогорске', aliases: ['светлагорск'] },
  { slug: 'rechitsa', name: 'Речица', region: 'Гомельская обл.', coords: [52.3617, 30.3916], kind: 'regional', inName: 'в Речице', aliases: ['рэчыца'] },
  { slug: 'zhodino', name: 'Жодино', region: 'Минская обл.', coords: [54.0981, 28.3225], kind: 'regional', inName: 'в Жодино', aliases: ['жодзіна'] },
  { slug: 'slutsk', name: 'Слуцк', region: 'Минская обл.', coords: [53.0274, 27.5595], kind: 'regional', inName: 'в Слуцке', aliases: ['слуцк'] },
  { slug: 'kobrin', name: 'Кобрин', region: 'Брестская обл.', coords: [52.2138, 24.3564], kind: 'regional', inName: 'в Кобрине', aliases: ['кобрын'] },

  // Минская область — города, райцентры и крупные посёлки
  { slug: 'dzerzhinsk', name: 'Дзержинск', region: 'Минская обл.', coords: [53.6832, 27.138], kind: 'town', aliases: ['дзяржынск', 'койданава'] },
  { slug: 'vileika', name: 'Вилейка', region: 'Минская обл.', coords: [54.4914, 26.9111], kind: 'town', aliases: ['вілейка'] },
  { slug: 'smolevichi', name: 'Смолевичи', region: 'Минская обл.', coords: [54.0228, 28.0914], kind: 'town', aliases: ['смалявічы'] },
  { slug: 'marina_gorka', name: 'Марьина Горка', region: 'Минская обл.', coords: [53.5078, 28.147], kind: 'town', aliases: ['мар’іна горка'] },
  { slug: 'stolbtsy', name: 'Столбцы', region: 'Минская обл.', coords: [53.4808, 26.7442], kind: 'town', aliases: ['стаўбцы'] },
  { slug: 'nesvizh', name: 'Несвиж', region: 'Минская обл.', coords: [53.2189, 26.6664], kind: 'town', inName: 'в Несвиже', aliases: ['нясвіж'] },
  { slug: 'zaslavl', name: 'Заславль', region: 'Минская обл.', coords: [54.008, 27.285], kind: 'town', aliases: ['заслаўе'] },
  { slug: 'fanipol', name: 'Фаниполь', region: 'Минская обл.', coords: [53.75, 27.333], kind: 'town', aliases: ['фаніпаль'] },
  { slug: 'logoisk', name: 'Логойск', region: 'Минская обл.', coords: [54.2014, 27.8492], kind: 'town', aliases: ['лагойск'] },
  { slug: 'berezino', name: 'Березино', region: 'Минская обл.', coords: [53.8392, 28.9878], kind: 'town', aliases: ['беразано', 'беразіно'] },
  { slug: 'kleck', name: 'Клецк', region: 'Минская обл.', coords: [53.0636, 26.6322], kind: 'town', aliases: ['клецк'] },
  { slug: 'kopyl', name: 'Копыль', region: 'Минская обл.', coords: [53.1517, 27.0914], kind: 'town', aliases: ['капыль'] },
  { slug: 'krupki', name: 'Крупки', region: 'Минская обл.', coords: [54.3178, 29.1372], kind: 'town', aliases: ['крупкі'] },
  { slug: 'lyuban', name: 'Любань', region: 'Минская обл.', coords: [52.7986, 28.0047], kind: 'town', aliases: ['любань'] },
  { slug: 'myadel', name: 'Мядель', region: 'Минская обл.', coords: [54.8781, 26.9372], kind: 'town', aliases: ['мядзел'] },
  { slug: 'naroch', name: 'Нарочь', region: 'Минская обл.', coords: [54.9097, 26.7078], kind: 'village', inName: 'на Нарочи', aliases: ['нарач'] },
  { slug: 'starye_dorogi', name: 'Старые Дороги', region: 'Минская обл.', coords: [53.0389, 28.265], kind: 'town', aliases: ['старыя дарогі'] },
  { slug: 'uzda', name: 'Узда', region: 'Минская обл.', coords: [53.465, 27.2147], kind: 'town', aliases: ['узда'] },
  { slug: 'cherven', name: 'Червень', region: 'Минская обл.', coords: [53.7097, 28.4314], kind: 'town', aliases: ['чэрвень'] },
  { slug: 'volozhin', name: 'Воложин', region: 'Минская обл.', coords: [54.0894, 26.5269], kind: 'town', aliases: ['валожын'] },
  { slug: 'borovlyany', name: 'Боровляны', region: 'Минский р-н', coords: [53.985, 27.675], kind: 'village', aliases: ['бараўляны'] },
  { slug: 'kolodishchi', name: 'Колодищи', region: 'Минский р-н', coords: [53.945, 27.782], kind: 'village', aliases: ['калодзішчы'] },
  { slug: 'machulishchi', name: 'Мачулищи', region: 'Минский р-н', coords: [53.775, 27.585], kind: 'village', aliases: ['мачулішчы'] },
  { slug: 'rudensk', name: 'Руденск', region: 'Пуховичский р-н', coords: [53.5958, 27.8644], kind: 'village', aliases: ['рудзенск'] },
  { slug: 'ivenets', name: 'Ивенец', region: 'Воложинский р-н', coords: [53.8906, 26.74], kind: 'village', aliases: ['івянец'] },

  // Брестская область
  { slug: 'bereza', name: 'Берёза', region: 'Брестская обл.', coords: [52.5314, 24.9786], kind: 'town', aliases: ['бяроза', 'береза'] },
  { slug: 'luninets', name: 'Лунинец', region: 'Брестская обл.', coords: [52.2461, 26.8047], kind: 'town', aliases: ['лунінец'] },
  { slug: 'ivatsevichi', name: 'Ивацевичи', region: 'Брестская обл.', coords: [52.709, 25.3406], kind: 'town', aliases: ['івацэвічы'] },
  { slug: 'pruzhany', name: 'Пружаны', region: 'Брестская обл.', coords: [52.5567, 24.4578], kind: 'town', aliases: ['пружаны'] },
  { slug: 'ivanovo', name: 'Иваново', region: 'Брестская обл.', coords: [52.145, 25.5364], kind: 'town', aliases: ['іванава', 'янов'] },
  { slug: 'drogichin', name: 'Дрогичин', region: 'Брестская обл.', coords: [52.1875, 25.1597], kind: 'town', aliases: ['драгічын'] },
  { slug: 'gantsevichi', name: 'Ганцевичи', region: 'Брестская обл.', coords: [52.7586, 26.4319], kind: 'town', aliases: ['ганцавічы'] },
  { slug: 'zhabinka', name: 'Жабинка', region: 'Брестская обл.', coords: [52.1983, 24.0114], kind: 'town', aliases: ['жабінка'] },
  { slug: 'stolin', name: 'Столин', region: 'Брестская обл.', coords: [51.8911, 26.8458], kind: 'town', aliases: ['столін'] },
  { slug: 'mikachevichi', name: 'Микашевичи', region: 'Брестская обл.', coords: [52.2203, 27.4736], kind: 'town', aliases: ['мікашэвічы'] },
  { slug: 'beloozersk', name: 'Белоозёрск', region: 'Брестская обл.', coords: [52.4731, 25.1789], kind: 'town', aliases: ['белаазёрск', 'белоозерск'] },
  { slug: 'malorita', name: 'Малорита', region: 'Брестская обл.', coords: [51.7908, 24.0736], kind: 'town', aliases: ['маларыта'] },
  { slug: 'lyakhovichi', name: 'Ляховичи', region: 'Брестская обл.', coords: [53.0389, 26.2656], kind: 'town', aliases: ['ляхавічы'] },
  { slug: 'kamenets', name: 'Каменец', region: 'Брестская обл.', coords: [52.4008, 23.8167], kind: 'town', aliases: ['камянец'] },
  { slug: 'david_gorodok', name: 'Давид-Городок', region: 'Брестская обл.', coords: [52.0558, 27.2139], kind: 'town', aliases: ['давыд-гарадок'] },
  { slug: 'vysokoe', name: 'Высокое', region: 'Брестская обл.', coords: [52.3686, 23.3742], kind: 'town', aliases: ['высокае'] },
  { slug: 'telekhany', name: 'Телеханы', region: 'Ивацевичский р-н', coords: [52.515, 25.843], kind: 'village', aliases: ['целяханы'] },
  { slug: 'ruzhany', name: 'Ружаны', region: 'Пружанский р-н', coords: [52.8658, 24.8906], kind: 'village', aliases: ['ружаны'] },

  // Гродненская область
  { slug: 'slonim', name: 'Слоним', region: 'Гродненская обл.', coords: [53.0933, 25.3164], kind: 'town', aliases: ['слонім'] },
  { slug: 'volkovysk', name: 'Волковыск', region: 'Гродненская обл.', coords: [53.1561, 24.4514], kind: 'town', aliases: ['ваўкавыск'] },
  { slug: 'smorgon', name: 'Сморгонь', region: 'Гродненская обл.', coords: [54.4797, 26.3958], kind: 'town', aliases: ['смаргонь'] },
  { slug: 'novogrudok', name: 'Новогрудок', region: 'Гродненская обл.', coords: [53.5975, 25.8192], kind: 'town', aliases: ['навагрудак'] },
  { slug: 'oshmyany', name: 'Ошмяны', region: 'Гродненская обл.', coords: [54.4239, 25.9367], kind: 'town', aliases: ['ашмяны'] },
  { slug: 'shchuchin', name: 'Щучин', region: 'Гродненская обл.', coords: [53.6033, 24.7467], kind: 'town', aliases: ['шчучын'] },
  { slug: 'mosty', name: 'Мосты', region: 'Гродненская обл.', coords: [53.4125, 24.5386], kind: 'town', aliases: ['масты'] },
  { slug: 'ostrovets', name: 'Островец', region: 'Гродненская обл.', coords: [54.6139, 25.9553], kind: 'town', aliases: ['астравец'] },
  { slug: 'skidel', name: 'Скидель', region: 'Гродненская обл.', coords: [53.5881, 24.2497], kind: 'town', aliases: ['скідзель'] },
  { slug: 'berezovka', name: 'Берёзовка', region: 'Гродненская обл.', coords: [53.7219, 25.4992], kind: 'town', aliases: ['бярозаўка', 'березовка'] },
  { slug: 'ivye', name: 'Ивье', region: 'Гродненская обл.', coords: [53.9317, 25.7725], kind: 'town', aliases: ['іўе'] },
  { slug: 'dyatlovo', name: 'Дятлово', region: 'Гродненская обл.', coords: [53.4644, 25.4058], kind: 'town', aliases: ['дзятлава'] },
  { slug: 'svisloch', name: 'Свислочь', region: 'Гродненская обл.', coords: [53.0358, 24.0958], kind: 'town', aliases: ['свіслач'] },
  { slug: 'korelichi', name: 'Кореличи', region: 'Гродненская обл.', coords: [53.5681, 26.1372], kind: 'village', aliases: ['карэлічы'] },
  { slug: 'voronovo', name: 'Вороново', region: 'Гродненская обл.', coords: [54.1489, 25.3133], kind: 'village', aliases: ['воранава'] },
  { slug: 'zelva', name: 'Зельва', region: 'Гродненская обл.', coords: [53.1503, 24.8153], kind: 'village', aliases: ['зэльва'] },
  { slug: 'mir', name: 'Мир', region: 'Кореличский р-н', coords: [53.4536, 26.4664], kind: 'village', aliases: ['мір'] },

  // Гомельская область
  { slug: 'kalinkovichi', name: 'Калинковичи', region: 'Гомельская обл.', coords: [52.1286, 29.3333], kind: 'town', aliases: ['калінкавічы'] },
  { slug: 'rogachev', name: 'Рогачёв', region: 'Гомельская обл.', coords: [53.0933, 30.0497], kind: 'town', aliases: ['рагачоў', 'рогачев'] },
  { slug: 'dobrush', name: 'Добруш', region: 'Гомельская обл.', coords: [52.4125, 31.3217], kind: 'town', aliases: ['добруш'] },
  { slug: 'zhitkovichi', name: 'Житковичи', region: 'Гомельская обл.', coords: [52.2169, 27.8561], kind: 'town', aliases: ['жыткавічы'] },
  { slug: 'khoiniki', name: 'Хойники', region: 'Гомельская обл.', coords: [51.8894, 29.9639], kind: 'town', aliases: ['хойнікі'] },
  { slug: 'petrikov', name: 'Петриков', region: 'Гомельская обл.', coords: [52.1289, 28.4942], kind: 'town', aliases: ['петрыкаў'] },
  { slug: 'elsk', name: 'Ельск', region: 'Гомельская обл.', coords: [51.8153, 29.1517], kind: 'town', aliases: ['ельск'] },
  { slug: 'buda_koshelevo', name: 'Буда-Кошелёво', region: 'Гомельская обл.', coords: [52.7183, 30.5697], kind: 'town', aliases: ['буда-кашалёва', 'буда-кошелево'] },
  { slug: 'narovlya', name: 'Наровля', region: 'Гомельская обл.', coords: [51.7967, 29.5008], kind: 'town', aliases: ['нароўля'] },
  { slug: 'vetka', name: 'Ветка', region: 'Гомельская обл.', coords: [52.5594, 31.1794], kind: 'town', aliases: ['ветка'] },
  { slug: 'chechersk', name: 'Чечерск', region: 'Гомельская обл.', coords: [52.9169, 30.9164], kind: 'town', aliases: ['чачэрск'] },
  { slug: 'vasilevichi', name: 'Василевичи', region: 'Гомельская обл.', coords: [52.2519, 29.8306], kind: 'town', aliases: ['васілевічы'] },
  { slug: 'turov', name: 'Туров', region: 'Житковичский р-н', coords: [52.0694, 27.7358], kind: 'village', aliases: ['тураў'] },
  { slug: 'lelchitsy', name: 'Лельчицы', region: 'Гомельская обл.', coords: [51.7867, 28.3289], kind: 'village', aliases: ['лельчыцы'] },
  { slug: 'oktyabrskiy', name: 'Октябрьский', region: 'Гомельская обл.', coords: [52.6439, 28.8825], kind: 'village', aliases: ['акцябрскі'] },
  { slug: 'korma', name: 'Корма', region: 'Гомельская обл.', coords: [53.1306, 30.8031], kind: 'village', aliases: ['карма'] },
  { slug: 'loev', name: 'Лоев', region: 'Гомельская обл.', coords: [51.9458, 30.7953], kind: 'village', aliases: ['лоеў'] },
  { slug: 'bragin', name: 'Брагин', region: 'Гомельская обл.', coords: [51.7825, 30.2683], kind: 'village', aliases: ['брагін'] },

  // Витебская область
  { slug: 'postavy', name: 'Поставы', region: 'Витебская обл.', coords: [55.1158, 26.8422], kind: 'town', aliases: ['паставы'] },
  { slug: 'glubokoe', name: 'Глубокое', region: 'Витебская обл.', coords: [55.1386, 27.6906], kind: 'town', inName: 'в Глубоком', aliases: ['глыбокае'] },
  { slug: 'lepel', name: 'Лепель', region: 'Витебская обл.', coords: [54.8814, 28.6989], kind: 'town', aliases: ['лепель'] },
  { slug: 'novolukoml', name: 'Новолукомль', region: 'Витебская обл.', coords: [54.6592, 29.1497], kind: 'town', aliases: ['навалукомль'] },
  { slug: 'gorodok', name: 'Городок', region: 'Витебская обл.', coords: [55.4622, 29.9844], kind: 'town', aliases: ['гарадок'] },
  { slug: 'baran', name: 'Барань', region: 'Витебская обл.', coords: [54.4792, 30.3158], kind: 'town', aliases: ['барань'] },
  { slug: 'tolochin', name: 'Толочин', region: 'Витебская обл.', coords: [54.4086, 29.6956], kind: 'town', aliases: ['талачын'] },
  { slug: 'braslav', name: 'Браслав', region: 'Витебская обл.', coords: [55.6414, 27.0419], kind: 'town', aliases: ['браслаў'] },
  { slug: 'chashniki', name: 'Чашники', region: 'Витебская обл.', coords: [54.8569, 29.1608], kind: 'town', aliases: ['чашнікі'] },
  { slug: 'miory', name: 'Миоры', region: 'Витебская обл.', coords: [55.6225, 27.6283], kind: 'town', aliases: ['міёры'] },
  { slug: 'dubrovno', name: 'Дубровно', region: 'Витебская обл.', coords: [54.5719, 30.6881], kind: 'town', aliases: ['дуброўна'] },
  { slug: 'senno', name: 'Сенно', region: 'Витебская обл.', coords: [54.8128, 29.7086], kind: 'town', aliases: ['сянно'] },
  { slug: 'verkhnedvinsk', name: 'Верхнедвинск', region: 'Витебская обл.', coords: [55.7778, 27.9383], kind: 'town', aliases: ['верхнядзвінск'] },
  { slug: 'dokshitsy', name: 'Докшицы', region: 'Витебская обл.', coords: [54.8925, 27.7667], kind: 'town', aliases: ['докшыцы'] },
  { slug: 'ushachi', name: 'Ушачи', region: 'Витебская обл.', coords: [55.1789, 28.6139], kind: 'village', aliases: ['ушачы'] },
  { slug: 'sharkovshchina', name: 'Шарковщина', region: 'Витебская обл.', coords: [55.3672, 27.4675], kind: 'village', aliases: ['шаркаўшчына'] },
  { slug: 'shumilino', name: 'Шумилино', region: 'Витебская обл.', coords: [55.2994, 29.6203], kind: 'village', aliases: ['шуміліна'] },
  { slug: 'beshenkovichi', name: 'Бешенковичи', region: 'Витебская обл.', coords: [55.0447, 29.4561], kind: 'village', aliases: ['бешанковічы'] },
  { slug: 'liozno', name: 'Лиозно', region: 'Витебская обл.', coords: [55.0247, 30.7972], kind: 'village', aliases: ['лёзна'] },
  { slug: 'rossony', name: 'Россоны', region: 'Витебская обл.', coords: [55.9058, 28.8133], kind: 'village', aliases: ['расоны'] },

  // Могилёвская область
  { slug: 'osipovichi', name: 'Осиповичи', region: 'Могилёвская обл.', coords: [53.3011, 28.6386], kind: 'town', aliases: ['асіповічы'] },
  { slug: 'gorki', name: 'Горки', region: 'Могилёвская обл.', coords: [54.2858, 30.9864], kind: 'town', aliases: ['горкі'] },
  { slug: 'krichev', name: 'Кричев', region: 'Могилёвская обл.', coords: [53.7119, 31.7139], kind: 'town', aliases: ['крычаў'] },
  { slug: 'bykhov', name: 'Быхов', region: 'Могилёвская обл.', coords: [53.5219, 30.2458], kind: 'town', aliases: ['быхаў'] },
  { slug: 'kostyukovichi', name: 'Костюковичи', region: 'Могилёвская обл.', coords: [53.3414, 32.05], kind: 'town', aliases: ['касцюковічы'] },
  { slug: 'klimovichi', name: 'Климовичи', region: 'Могилёвская обл.', coords: [53.6075, 31.9583], kind: 'town', aliases: ['клімавічы'] },
  { slug: 'shklov', name: 'Шклов', region: 'Могилёвская обл.', coords: [54.2058, 30.2914], kind: 'town', aliases: ['шклоў'] },
  { slug: 'mstislavl', name: 'Мстиславль', region: 'Могилёвская обл.', coords: [54.0189, 31.7258], kind: 'town', aliases: ['мсціслаў'] },
  { slug: 'chausy', name: 'Чаусы', region: 'Могилёвская обл.', coords: [53.8058, 30.97], kind: 'town', aliases: ['чавусы'] },
  { slug: 'cherikov', name: 'Чериков', region: 'Могилёвская обл.', coords: [53.5683, 31.3831], kind: 'town', aliases: ['чэрыкаў'] },
  { slug: 'slavgorod', name: 'Славгород', region: 'Могилёвская обл.', coords: [53.4439, 31.0014], kind: 'town', aliases: ['слаўгарад'] },
  { slug: 'kirovsk', name: 'Кировск', region: 'Могилёвская обл.', coords: [53.2692, 29.4744], kind: 'town', aliases: ['кіраўск'] },
  { slug: 'klichev', name: 'Кличев', region: 'Могилёвская обл.', coords: [53.4908, 29.3358], kind: 'town', aliases: ['клічаў'] },
  { slug: 'belynichi', name: 'Белыничи', region: 'Могилёвская обл.', coords: [53.9964, 29.7106], kind: 'town', aliases: ['бялынічы'] },
  { slug: 'krugloe', name: 'Круглое', region: 'Могилёвская обл.', coords: [54.2489, 29.7953], kind: 'town', aliases: ['круглае'] },
  { slug: 'krasnopolye', name: 'Краснополье', region: 'Могилёвская обл.', coords: [53.3353, 31.3997], kind: 'village', aliases: ['краснаполле'] },
  { slug: 'dribin', name: 'Дрибин', region: 'Могилёвская обл.', coords: [54.1186, 31.0933], kind: 'village', aliases: ['дрыбін'] },
  { slug: 'khotimsk', name: 'Хотимск', region: 'Могилёвская обл.', coords: [53.4083, 32.5789], kind: 'village', aliases: ['хацімск'] },
  { slug: 'glusk', name: 'Глуск', region: 'Могилёвская обл.', coords: [52.8992, 28.6858], kind: 'village', aliases: ['глуск'] }
];

for (const city of BELARUS_CITIES) {
  city.nameBe = cities[city.name];
  if (city.nameBe) city.aliases = [...(city.aliases || []), city.nameBe];
}

const BY_SLUG = new Map<string, BelarusSettlement>(BELARUS_CITIES.map((c) => [c.slug, c]));

const norm = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/^(г\.|д\.|аг\.|г\.п\.|п\.|город|деревня|агрогородок|посёлок|поселок)\s+/i, '');

export function findCityBySlug(slug?: string | null): BelarusSettlement | null {
  if (!slug) return null;
  return BY_SLUG.get(slug.trim().toLowerCase()) || null;
}

export function findCityByName(query?: string | null): BelarusSettlement | null {
  if (!query) return null;
  const q = norm(query);
  if (!q) return null;
  return (
    BELARUS_CITIES.find((c) => norm(c.name) === q || c.slug === q || (c.aliases || []).some((a) => norm(a) === q)) ||
    null
  );
}

export function searchBelarusCities(query: string, limit = 20): BelarusSettlement[] {
  const q = norm(query);
  if (!q) return BELARUS_CITIES.slice(0, limit);
  const starts: BelarusSettlement[] = [];
  const includes: BelarusSettlement[] = [];
  for (const c of BELARUS_CITIES) {
    const names = [norm(c.name), c.slug, ...(c.aliases || []).map(norm)];
    if (names.some((n) => n.startsWith(q))) starts.push(c);
    else if (names.some((n) => n.includes(q)) || norm(c.region).includes(q)) includes.push(c);
  }
  return [...starts, ...includes].slice(0, limit);
}

// Красивая подпись под логотипом («ДА! МИНСК», «ДА! ГРОДНО», «ДА! НАРОЧЬ»)
export function cityTaglineOf(cityName?: string | null): string {
  const raw = (cityName || 'Минск').trim();
  const clean = raw.replace(/^(г\.|д\.|аг\.|г\.п\.|п\.)\s*/i, '').trim() || 'Минск';
  return `ДА! ${clean.toUpperCase()}`;
}

// Фраза для заголовков («в Минске», «в Гродно», а для произвольных сёл — «в Несвиже» или «в <название>» / «рядом с тобой»)
export function inCityPhrase(cityId?: string | null, cityName?: string | null): string {
  const known = findCityBySlug(cityId) || findCityByName(cityName);
  if (known?.inName) return known.inName;
  const label = (known?.name || cityName || '').trim();
  if (!label) return 'в Минске';
  if (/^(д\.|аг\.|п\.|г\.п\.)/i.test(label)) return 'рядом с тобой';
  // Несклоняемые на -о/-е/-и/-ы оставляем аккуратно или нейтрально «в городе <Название>»
  return `в г. ${label}`;
}

function distKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Определить город сходки по её координатам [lat, lng] (и сохранённым cityId/cityName, если они есть).
 * Внутри МКАД и спальных районов Минска (до 11.2 км от центра) считаем Минском, чтобы Уручье или Новая Боровая
 * не подписывались Колодищами/Боровлянами, если сам автор явно не написал пригород в адресе.
 */
export function resolveEventCityFromLatLng(
  lat?: number | null,
  lng?: number | null,
  locationName?: string | null,
  savedCityId?: string | null,
  savedCityName?: string | null
): { cityId: string; cityName: string } {
  const cleanSavedId = (savedCityId || '').trim().toLowerCase();
  const cleanSavedName = (savedCityName || '').trim();
  if (cleanSavedId && cleanSavedName) {
    const known = findCityBySlug(cleanSavedId);
    return { cityId: cleanSavedId, cityName: known?.name || cleanSavedName };
  }
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { cityId: 'minsk', cityName: 'Минск' };
  }

  const minsk = BY_SLUG.get('minsk')!;
  const dMinsk = distKm(lat, lng, minsk.coords[0], minsk.coords[1]);
  if (dMinsk <= 11.2) {
    const lowLoc = (locationName || '').toLowerCase().replace(/ё/g, 'е');
    for (const subSlug of ['borovlyany', 'kolodishchi', 'machulishchi'] as const) {
      const sub = BY_SLUG.get(subSlug);
      if (sub && lowLoc.includes(norm(sub.name).slice(0, 6))) {
        return { cityId: sub.slug, cityName: sub.name };
      }
    }
    return { cityId: 'minsk', cityName: 'Минск' };
  }

  let best = minsk;
  let bestDist = dMinsk;
  for (const c of BELARUS_CITIES) {
    const d = distKm(lat, lng, c.coords[0], c.coords[1]);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return { cityId: best.slug, cityName: best.name };
}

/**
 * Проверить, упомянут ли уже город в строке адреса (как отдельное слово, чтобы «ул. Брестская» не считалась Брестом).
 */
export function locationMentionsCity(locationName: string, cityName?: string | null, cityId?: string | null): boolean {
  const loc = (locationName || '').trim().toLowerCase().replace(/ё/g, 'е');
  if (!loc) return false;
  const known = findCityBySlug(cityId) || findCityByName(cityName);
  const rawCity = (known?.name || cityName || '').trim();
  const bareCity = norm(rawCity);
  if (!bareCity) return false;

  const candidates = new Set<string>([bareCity]);
  if (known?.inName) candidates.add(known.inName.toLowerCase().replace(/ё/g, 'е'));
  for (const al of known?.aliases || []) {
    const n = norm(al);
    if (n) candidates.add(n);
  }

  for (const token of candidates) {
    const re = new RegExp(`(?:^|[\\s,(«"·-])(?:г\\.\\s*|д\\.\\s*|аг\\.\\s*|г\\.п\\.\\s*|п\\.\\s*|город\\s*)?${escapeRe(token)}(?=$|[\\s,.)»"·-])`, 'i');
    if (re.test(loc)) return true;
  }
  return false;
}

/**
 * Подпись места с городом («Гродно · ул. Советская, 18»), когда сходка в другом городе или включён показ всех городов.
 * Если город уже написан автором в самом адресе, второй раз не дублируем.
 */
export function formatLocationWithCity(
  locationName: string,
  cityName?: string | null,
  opts?: { viewerCityId?: string | null; eventCityId?: string | null; alwaysShowCity?: boolean }
): string {
  const loc = (locationName || '').trim();
  const city = (cityName || '').trim();
  if (!city) return loc;
  const viewerId = (opts?.viewerCityId || 'minsk').trim().toLowerCase() || 'minsk';
  const evId = (opts?.eventCityId || '').trim().toLowerCase();
  const shouldShow = Boolean(opts?.alwaysShowCity || (evId && evId !== viewerId));
  if (!shouldShow) return loc;
  if (locationMentionsCity(loc, city, evId)) return loc;
  return loc ? `${city} · ${loc}` : city;
}
