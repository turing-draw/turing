// content-zh marks author/API diagnostics and unchanged content matching, outside product UI.
// 源码位置只接受仓库内的相对路径；所有跳转都从已验证的数据生成。
// A lesson must identify its own repository before a GitHub link can be built.
export const DEFAULT_SOURCE_REPO = null;

const length = value => Array.from(value).length;
const hasControls = value => /[\u0000-\u001f\u007f]/.test(value);
const encodable = value => { try { encodeURIComponent(value); return true; } catch { return false; } };
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export function parseSourceLocation(src) {
  if (typeof src !== "string" || length(src) > 200 || hasControls(src) || !encodable(src)) return null;
  const match = /^(.+):([1-9][0-9]*)$/.exec(src);
  if (!match) return null;
  const [, path, lineText] = match;
  const line = Number(lineText);
  if (!Number.isSafeInteger(line) || path.startsWith("/") || path.includes("\\") || path.includes(":")) return null;
  if (path.split("/").some(part => !part || part === "." || part === "..")) return null;
  return { path, line };
}

export function checkSourceRepo(repo) {
  if (!repo || typeof repo !== "object" || Array.isArray(repo) ||
      Object.keys(repo).some(key => !["owner", "repo", "commit"].includes(key))) throw new Error("sourceRepo 必须包含 owner、repo、commit"); // content-zh
  if (typeof repo.owner !== "string" || !/^(?=.{1,39}$)[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/.test(repo.owner)) throw new Error("sourceRepo.owner 必须是 GitHub 用户或组织名"); // content-zh
  if (typeof repo.repo !== "string" || !/^[a-zA-Z0-9_.-]{1,100}$/.test(repo.repo) || repo.repo === "." || repo.repo === "..") throw new Error("sourceRepo.repo 必须是 GitHub 仓库名"); // content-zh
  if (typeof repo.commit !== "string" || !/^[a-fA-F0-9]{7,40}$/.test(repo.commit)) throw new Error("sourceRepo.commit 必须是 7–40 位提交哈希"); // content-zh
  return { owner: repo.owner, repo: repo.repo, commit: repo.commit };
}

export function checkSourceFields(kind, item) {
  const at = `${kind} ${item.id}`;
  if (item.code !== undefined) {
    const names = Array.isArray(item.code) ? item.code : [item.code];
    if (names.length < 1 || names.length > 6 || names.some(name => typeof name !== "string" || !name.trim() || length(name) > 80 || hasControls(name) || !encodable(name))) {
      throw new Error(`${at} 的 code 必须是非空字符串或最多 6 个非空字符串（每项 ≤80 字）`); // content-zh
    }
  }
  if (item.src !== undefined && !parseSourceLocation(item.src)) throw new Error(`${at} 的 src 必须是仓库相对路径:正行号（≤200 字）`); // content-zh
  if (item.refs !== undefined) {
    if (!Array.isArray(item.refs) || item.refs.length > 6) throw new Error(`${at} 的 refs 必须是最多 6 项的数组`); // content-zh
    item.refs.forEach((ref, index) => {
      const where = `${at} 的 refs[${index}]`; // content-zh
      if (!ref || typeof ref !== "object" || Array.isArray(ref) || Object.keys(ref).some(key => !["code", "src", "side"].includes(key))) throw new Error(`${where} 必须包含 code 和可选的 src、side`); // content-zh
      if (typeof ref.code !== "string" || length(ref.code) > 80 || hasControls(ref.code) || !encodable(ref.code) || (!ref.code.trim() && !(ref.code === "" && ref.src !== undefined))) throw new Error(`${where}.code 必须是最多 80 字的字符串`); // content-zh
      if (ref.src !== undefined && !parseSourceLocation(ref.src)) throw new Error(`${where}.src 必须是仓库相对路径:正行号（≤200 字）`); // content-zh
      if (ref.side !== undefined && !["发送", "接收"].includes(ref.side)) throw new Error(`${where}.side 只能是发送或接收`); // content-zh
    });
  }
}

/** 老字段保留供旧客户端读取，同时生成统一的展示格式。 */
export function normalizeSourceFields(kind, item) {
  checkSourceFields(kind, item);
  if (item.refs === undefined && (item.code !== undefined || item.src !== undefined)) {
    const names = item.code === undefined ? [""] : Array.isArray(item.code) ? item.code : [item.code];
    item.refs = names.map(code => ({ code, ...(item.src !== undefined ? { src: item.src } : {}) }));
  }
}

/** Reject external hosts, credentials, unknown schemes and unexpected protocol authorities. */
export function isAllowedSourceUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.port) return false;
    if (url.protocol === "https:") return url.hostname === "github.com";
    if (url.protocol === "vscode:" || url.protocol === "cursor:") return url.hostname === "file" && !url.search && !url.hash;
    if (url.protocol === "idea:") return url.hostname === "open" && !url.hash;
    if (url.protocol === "jetbrains:") return ["pycharm", "idea"].includes(url.hostname) && url.pathname === "/navigate/reference" && !url.hash;
    return false;
  } catch { return false; }
}

export function githubSourceUrl(src, sourceRepo = DEFAULT_SOURCE_REPO) {
  const location = parseSourceLocation(src);
  if (!location) return null;
  try {
    const { owner, repo, commit } = checkSourceRepo(sourceRepo);
    const path = location.path.split("/").map(encode).join("/");
    const url = `https://github.com/${encode(owner)}/${encode(repo)}/blob/${encode(commit)}/${path}#L${location.line}`;
    return isAllowedSourceUrl(url) ? url : null;
  } catch { return null; }
}

/** 接受 POSIX 或 Windows 绝对目录，不接受目录穿越或 URL。 */
export function normalizeSourceRoot(root) {
  if (typeof root !== "string" || !root || length(root) > 1000 || hasControls(root) || !encodable(root)) return null;
  const path = root.replace(/\\/g, "/");
  if (!path.startsWith("/") && !/^[A-Za-z]:\//.test(path)) return null;
  if (path.startsWith("//") || path.split("/").some(part => part === "." || part === "..")) return null;
  if (path.slice(/^[A-Za-z]:/.test(path) ? 2 : 0).includes(":")) return null;
  const trimmed = path.replace(/\/+$/, "");
  return /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}/` : trimmed || "/";
}

export function ideSourceUrl(src, root, ide) {
  const location = parseSourceLocation(src), base = normalizeSourceRoot(root);
  if (!location || !base || !["vscode", "cursor", "idea", "jetbrains-pycharm", "jetbrains-idea"].includes(ide)) return null;
  const absolute = `${base.replace(/\/+$/, "")}/${location.path}`;
  let url;
  if (ide === "idea") url = `idea://open?file=${encode(absolute)}&line=${location.line}`;
  else if (ide.startsWith("jetbrains-")) {
    const project = base.split("/").filter(Boolean).at(-1);
    if (!project || /^[A-Za-z]:$/.test(project)) return null;
    url = `jetbrains://${ide.slice("jetbrains-".length)}/navigate/reference?project=${encode(project)}&path=${encode(location.path)}:${location.line}`;
  }
  else {
    const encodedPath = absolute.split("/").map((part, index) => index === 0 && /^[A-Za-z]:$/.test(part) ? part : encode(part)).join("/");
    url = `${ide}://file/${encodedPath}:${location.line}`;
  }
  return isAllowedSourceUrl(url) ? url : null;
}
