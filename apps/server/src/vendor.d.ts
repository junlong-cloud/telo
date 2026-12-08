declare module 'word-extractor' {
  export default class WordExtractor {
    extract(input: Buffer | string): Promise<{
      getBody(): string;
      getHeaders?(): string;
      getFooters?(): string;
      getFootnotes?(): string;
    }>;
  }
}
