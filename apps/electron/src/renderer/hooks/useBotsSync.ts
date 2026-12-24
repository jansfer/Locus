import { useEffect } from 'react'
import { useSetAtom } from 'jotai'
import { botsAtom, botsLoadedAtom } from '@/atoms/bot-atoms'

/** 在常驻组件（如 LeftSidebar）挂载一次：加载 Bot 列表并订阅主进程变更推送 */
export function useBotsSync(): void {
  const setBots = useSetAtom(botsAtom)
  const setLoaded = useSetAtom(botsLoadedAtom)

  useEffect(() => {
    let disposed = false
    const refresh = (): void => {
      window.electronAPI.listBots()
        .then((list) => {
          if (disposed) return
          setBots(list)
          setLoaded(true)
        })
        .catch((err: unknown) => {
          console.error('[Bots] 加载 Bot 列表失败:', err)
          if (!disposed) setLoaded(true)
        })
    }
    refresh()
    const unsubscribe = window.electronAPI.onBotChanged(() => {
      if (!disposed) refresh()
    })
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [setBots, setLoaded])
}
