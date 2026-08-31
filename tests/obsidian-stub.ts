export class TFile {
  constructor(
    public path: string,
    public stat: { mtime: number } = { mtime: 0 },
  ) {}
}

export class TFolder {
  constructor(public path: string) {}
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
