'use client'

import { skipToken, useQuery } from '@tanstack/react-query'

import { QUERY_KEYS } from '@/constants/query'
import { queryClient } from '@/lib/query-client'
import {
  PairIndexSchema,
  matchTutorials,
  type Pair,
  type StyleLibrary,
} from './paired'

export type LocalLibrary = {
  directory: FileSystemDirectoryHandle
  samples?: { trio: string; paint: string }
  styles?: StyleLibrary
  cases: Pair[]
}

type PickerWindow = Window & {
  showDirectoryPicker?: (options: {
    mode: 'read'
  }) => Promise<FileSystemDirectoryHandle>
}

export function useLocalLibrary() {
  return useQuery<LocalLibrary | null>(
    {
      queryKey: QUERY_KEYS.tutorialPairs,
      queryFn: skipToken,
      gcTime: Infinity,
      staleTime: Infinity,
      structuralSharing: false,
    },
    queryClient,
  ).data
}

export async function connectLibrary() {
  const host = window as PickerWindow
  if (!host.showDirectoryPicker) return 'unsupported'
  try {
    const directory = await host.showDirectoryPicker({ mode: 'read' })
    const file = await (await directory.getFileHandle('cases.json')).getFile()
    if (file.size > 150 * 1024 * 1024) return 'invalid'
    const { cases, samples, styles } = PairIndexSchema.parse(
      JSON.parse(await file.text()),
    )
    await directory.getDirectoryHandle('media')
    queryClient.setQueryData<LocalLibrary>(QUERY_KEYS.tutorialPairs, {
      directory,
      cases,
      samples,
      styles,
    })
    return 'connected'
  } catch (error) {
    return error instanceof DOMException && error.name === 'AbortError'
      ? 'cancelled'
      : 'invalid'
  }
}

export function disconnectLibrary() {
  queryClient.setQueryData(QUERY_KEYS.tutorialPairs, null)
}

export async function readLocalMedia(
  directory: FileSystemDirectoryHandle,
  path: string,
) {
  const [folder, sub, file] = path.split('/')
  const root = await directory.getDirectoryHandle(folder)
  const shard = await root.getDirectoryHandle(sub)
  return (await shard.getFileHandle(file)).getFile()
}

export function localTutorialMatches(
  question: string,
  host?: string,
  scope?: string,
) {
  const library = queryClient.getQueryData<LocalLibrary>(
    QUERY_KEYS.tutorialPairs,
  )
  if (!library || scope?.startsWith('Anime style cards.')) return []
  const selected = scope?.match(
    /^Tutorial for ([a-z0-9.-]+), (?:case ([0-9a-f]{20})|exercise )/,
  )
  return matchTutorials(
    library.cases,
    question,
    selected?.[1] ?? host,
    selected?.[2],
  )
}
