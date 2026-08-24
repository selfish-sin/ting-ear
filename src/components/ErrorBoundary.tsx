import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
  error: Error | null
  componentStack: string | null
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, error: null, componentStack: null }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ componentStack: info.componentStack ?? null })
    console.error('[ErrorBoundary] uncaught render error:', error, info.componentStack)
  }

  /** 复制详情：错误信息 + 堆栈，供反馈问题用 */
  private handleCopyDetails = async (): Promise<void> => {
    const { error, componentStack } = this.state
    const text = [
      `页面出错了：${error?.message ?? '未知错误'}`,
      error?.stack ? `\n${error.stack}` : '',
      componentStack ? `\n组件堆栈：\n${componentStack}` : ''
    ].join('')
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      /* 剪贴板不可用时静默失败 */
    }
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex h-screen w-screen flex-col items-center justify-center bg-white p-8 text-gray-700 dark:bg-dark-bg dark:text-gray-300">
          <div className="max-w-md text-center">
            <h1 className="text-lg font-semibold text-gray-800 dark:text-gray-100">页面出错了</h1>
            <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
              渲染过程发生未预期的错误。请重新加载，或复制详情反馈。
            </p>
            <div className="mt-5 flex items-center justify-center gap-2">
              <button
                onClick={() => window.location.reload()}
                className="rounded-lg bg-primary px-4 py-2 text-sm text-white transition-colors hover:bg-primary/90"
              >
                重新加载
              </button>
              <button
                onClick={() => void this.handleCopyDetails()}
                className="rounded-lg border border-gray-200 px-4 py-2 text-sm text-gray-600 transition-colors hover:bg-gray-50 dark:border-dark-border dark:text-gray-300 dark:hover:bg-white/5"
              >
                复制详情
              </button>
            </div>
            <details className="mt-6 rounded-lg bg-gray-100 p-3 text-left dark:bg-dark-surface">
              <summary className="cursor-pointer select-none text-xs text-gray-500 dark:text-gray-400">
                技术详情
              </summary>
              <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all text-xs text-gray-600 dark:text-gray-300">
                {this.state.error?.message}
                {this.state.error?.stack ? `\n\n${this.state.error.stack}` : ''}
                {this.state.componentStack ? `\n\n${this.state.componentStack}` : ''}
              </pre>
            </details>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
