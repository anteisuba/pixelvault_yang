/**
 * 一块代码没下载下来（断网、刚换了新版本）。运行时会记住这次失败，重画多少遍结果都一样，
 * 只有整页重开才会重新去拿：出错页的「重试」遇到它就整页重开。
 */
export function isCodeDownloadError(error: Error): boolean {
  return error.name === 'ChunkLoadError'
}
