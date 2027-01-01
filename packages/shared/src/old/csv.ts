export class Csv {
  private cell = '';
  private row: string[] = [];
  private at: 0 | 1 | 2 = 0;
  private wasCR = false;
  private sep = '';

  constructor(
    private onRow: (cells: string[]) => void,
    private readonly most = 200_000,
  ) {}

  private decide(text: string): void {
    const line = /^[^\r\n]*/.exec(text)![0];
    this.sep = line.includes('\t') ? '\t' : line.includes(';') && !line.includes(',') ? ';' : ',';
  }

  push(text: string): void {
    if (!text) return;
    if (!this.sep) this.decide(text);
    const { sep } = this;
    let from = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (this.at === 1) {
        if (c === '"') {
          this.cell += text.slice(from, i);
          this.at = 2;
          from = i + 1;
        }
        continue;
      }
      if (this.at === 2 && c === '"') {
        this.cell += '"';
        this.at = 1;
        from = i + 1;
        continue;
      }
      const cr = this.wasCR;
      this.wasCR = false;
      if (c === sep) {
        this.endCell(text.slice(from, i));
        from = i + 1;
      } else if (c === '\n' || c === '\r') {
        if (c === '\n' && cr) {
          from = i + 1;
          continue;
        }
        this.endCell(text.slice(from, i));
        this.endRow();
        from = i + 1;
        this.wasCR = c === '\r';
      } else if (c === '"' && this.at === 0 && !this.cell && from === i) {
        this.at = 1;
        from = i + 1;
      }
    }
    this.cell += text.slice(from);
    if (this.cell.length > this.most) throw new Error('A cell without an end');
  }

  end(): void {
    if (this.cell || this.row.length || this.at) {
      this.endCell('');
      this.endRow();
    }
  }

  private endCell(rest: string): void {
    this.row.push(this.cell + rest);
    this.cell = '';
    this.at = 0;
  }

  private endRow(): void {
    const { row } = this;
    this.row = [];
    if (row.length > 1 || row[0]!.trim()) this.onRow(row);
  }
}
