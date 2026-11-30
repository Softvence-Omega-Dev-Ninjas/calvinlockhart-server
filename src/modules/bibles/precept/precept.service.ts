// precept.service.ts
import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import axios from "axios";

const API_BASE = "https://bible.helloao.org/api/eng_kjv";
const HTTP_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 6;

export interface PreceptOfTheDay {
  bookId: string;
  bookName: string;
  chapterNumber: number;
  verseNumber: number;
  content: string;
  /** Day (UTC, YYYY-MM-DD) this precept belongs to. */
  date: string;
  timestamp: number;
}

interface ApiBook {
  id: string;
  name: string;
  commonName?: string;
  numberOfChapters: number;
}

/**
 * Text of one item from a chapter's `content` array. Verse content mixes
 * plain strings with objects such as { text, poem }, { noteId } and
 * { lineBreak }; only the text parts are kept.
 */
function itemText(inner: unknown): string {
  if (!Array.isArray(inner)) return "";
  return inner
    .map((p: unknown) => {
      if (typeof p === "string") return p;
      if (p && typeof p === "object" && "text" in p) {
        return String((p as { text: unknown }).text ?? "");
      }
      return "";
    })
    .filter((s) => s.trim().length > 0)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** FNV-1a hash → 32-bit seed. */
function hashSeed(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Small deterministic PRNG (mulberry32) so a day always maps to the same verse. */
function seededRandom(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

@Injectable()
export class RandomContentService {
  private readonly logger = new Logger(RandomContentService.name);

  private booksCache: { books: ApiBook[]; fetchedAt: number } | null = null;
  private todayCache: PreceptOfTheDay | null = null;
  private lastGood: PreceptOfTheDay | null = null;

  /**
   * Only items of type "verse" are verses. The API also returns
   * "line_break", "heading" and Psalm titles ("hebrew_subtitle"); the old
   * code read content[0] blindly and crashed on the leading line_break that
   * the API now puts at the start of almost every chapter.
   */
  static versesFromContent(
    content: unknown,
  ): { number: number; text: string }[] {
    if (!Array.isArray(content)) return [];
    const verses: { number: number; text: string }[] = [];
    for (const item of content) {
      if (!item || typeof item !== "object") continue;
      const it = item as { type?: string; number?: unknown; content?: unknown };
      if (it.type !== "verse") continue;
      const number = Number(it.number);
      const text = itemText(it.content);
      if (Number.isInteger(number) && number > 0 && text) {
        verses.push({ number, text });
      }
    }
    return verses;
  }

  static dayKey(date = new Date()): string {
    return date.toISOString().slice(0, 10);
  }

  private async getBooks(): Promise<ApiBook[]> {
    const ONE_DAY = 24 * 60 * 60 * 1000;
    if (
      this.booksCache &&
      Date.now() - this.booksCache.fetchedAt < ONE_DAY &&
      this.booksCache.books.length
    ) {
      return this.booksCache.books;
    }
    const res = await axios.get(`${API_BASE}/books.json`, {
      timeout: HTTP_TIMEOUT_MS,
    });
    const books: ApiBook[] = (res.data?.books ?? []).filter(
      (b: ApiBook) => b?.id && Number(b.numberOfChapters) > 0,
    );
    if (!books.length) throw new Error("Bible API returned no books");
    this.booksCache = { books, fetchedAt: Date.now() };
    return books;
  }

  private async getChapterVerses(bookId: string, chapter: number) {
    const res = await axios.get(`${API_BASE}/${bookId}/${chapter}.json`, {
      timeout: HTTP_TIMEOUT_MS,
    });
    return RandomContentService.versesFromContent(res.data?.chapter?.content);
  }

  /**
   * Same verse for everyone for the whole (UTC) day; a new one each day.
   * If the Bible API is unreachable, the last successful precept is served
   * instead of an error.
   */
  async getPreceptOfTheDay(date = new Date()): Promise<PreceptOfTheDay> {
    const day = RandomContentService.dayKey(date);
    if (this.todayCache?.date === day) return this.todayCache;

    const rand = seededRandom(hashSeed(`precept-of-the-day:${day}`));

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const books = await this.getBooks();
        const book = books[Math.floor(rand() * books.length)];
        const chapter = Math.floor(rand() * Number(book.numberOfChapters)) + 1;
        const verses = await this.getChapterVerses(book.id, chapter);
        if (!verses.length) {
          this.logger.warn(`No verses in ${book.id} ${chapter}, retrying`);
          continue;
        }
        const verse = verses[Math.floor(rand() * verses.length)];
        const precept: PreceptOfTheDay = {
          bookId: book.id,
          bookName: book.commonName || book.name,
          chapterNumber: chapter,
          verseNumber: verse.number,
          content: verse.text,
          date: day,
          timestamp: Date.now(),
        };
        this.todayCache = precept;
        this.lastGood = precept;
        return precept;
      } catch (error: any) {
        this.logger.error(
          `Precept of the day attempt ${attempt} failed: ${error?.message}`,
        );
      }
    }

    if (this.lastGood) {
      this.logger.warn("Serving last known precept of the day");
      return this.lastGood;
    }
    throw new ServiceUnavailableException(
      "Precept of the day is temporarily unavailable",
    );
  }
}
