export class TFile {
  constructor(
    public path: string,
    public stat: { mtime: number } = { mtime: 0 },
  ) {}
}

export class TFolder {
  constructor(public path: string) {}

  get name(): string {
    if (!this.path) {
      return "";
    }
    const parts = this.path.split("/");
    return parts[parts.length - 1] ?? "";
  }

  isRoot(): boolean {
    return this.path === "";
  }
}

export class FuzzySuggestModal<T> {
  constructor(..._args: unknown[]) {}

  open(): void {}
}

export class Plugin {}
export class PluginSettingTab {}
export class Setting {}
export const notices: string[] = [];

export class Notice {
  constructor(message: string) {
    notices.push(message);
  }
}
