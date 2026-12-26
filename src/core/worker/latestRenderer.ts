/**
 * Keeps a live preview up to date with fast-changing settings. One render runs at a time and
 * always finishes, so the picture keeps moving during a drag. Requests made meanwhile replace
 * each other, so only the newest is rendered next.
 */
export class LatestRenderer<Input, Output> {
  private busy = false;
  private next: { input: Input } | null = null;
  /** Changes on cancel, which orphans the running render's answer. */
  private generation = 0;

  constructor(
    /** Resolves to null when the render was abandoned. */
    private readonly render: (input: Input) => Promise<Output | null>,
    private readonly onResult: (input: Input, output: Output) => void,
    private readonly onError: (input: Input, error: Error) => void,
  ) {}

  request(input: Input): void {
    if (this.busy) this.next = { input };
    else void this.run(input);
  }

  /** Drops the running and waiting renders. New requests are still accepted. */
  cancel(): void {
    this.generation++;
    this.next = null;
  }

  private async run(input: Input): Promise<void> {
    this.busy = true;
    const generation = this.generation;
    try {
      const output = await this.render(input);
      if (output !== null && generation === this.generation) this.onResult(input, output);
    } catch (error) {
      if (generation === this.generation) {
        this.onError(input, error instanceof Error ? error : new Error(String(error)));
      }
    } finally {
      this.busy = false;
      const { next } = this;
      this.next = null;
      if (next) void this.run(next.input);
    }
  }
}
