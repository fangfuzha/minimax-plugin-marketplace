import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

// 只读快照：用于断言测试全程未触碰真实的 MiniMax Code 数据目录。
const DATA_DIR_NAME = '.' + 'minimax';
const REAL_MINIMAX = join(homedir(), DATA_DIR_NAME);

export async function snapshotRealMinimax() {
  if (!existsSync(REAL_MINIMAX)) return { exists: false };
  const top = (await readdir(REAL_MINIMAX)).sort();
  let plugins = [];
  try {
    plugins = (await readdir(join(REAL_MINIMAX, 'plugins'))).sort();
  } catch {
    plugins = [];
  }
  return {
    exists: true,
    top,
    plugins,
    sourcesJson: existsSync(join(REAL_MINIMAX, 'sources.json')),
    inbox: existsSync(join(REAL_MINIMAX, 'inbox')),
  };
}
