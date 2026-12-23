// @vitest-environment jsdom
/** 画廊里「我收藏过哪几件」：只问页里没说的、只问一次，刚点过的不被晚到的回答盖掉。 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { FAKE_GENERATION } from '@/test/api-helpers'
import { fakeServer } from '@/test/app-harness'
import type { GenerationRecord } from '@/types'

import { useMyLikes } from './use-my-likes'

const work = (id: string, isLiked?: boolean): GenerationRecord => ({
  ...FAKE_GENERATION,
  id,
  isLiked,
})

/** 每一发问了哪几件；`liked` 里的那些答「收藏过」。 */
function likesServer(
  liked: string[],
  ready: Promise<void> = Promise.resolve(),
) {
  const asked: string[] = []
  fakeServer().on('GET', '/api/likes', async (request) => {
    asked.push(request.nextUrl.searchParams.get('ids') ?? '')
    await ready
    return Response.json({ success: true, data: { likedIds: liked } })
  })
  return asked
}

function render(works: GenerationRecord[], signedIn = true) {
  return renderHook(
    (props: { works: GenerationRecord[]; signedIn: boolean }) =>
      useMyLikes(props.works, props.signedIn),
    { initialProps: { works, signedIn } },
  )
}

const hearts = (
  hook: ReturnType<typeof render>['result'],
  works: GenerationRecord[],
) => hook.current.withMyLikes(works).map((item) => Boolean(item.isLiked))

describe('useMyLikes', () => {
  it('按页问，翻页只问新来的；页里已经说了的不问', async () => {
    const asked = likesServer(['a', 'c'])
    const first = [work('a'), work('b'), work('known', true)]
    const { result, rerender } = render(first)

    await waitFor(() =>
      expect(hearts(result, first)).toEqual([true, false, true]),
    )
    const second = [...first, work('c')]
    rerender({ works: second, signedIn: true })
    await waitFor(() =>
      expect(hearts(result, second)).toEqual([true, false, true, true]),
    )
    expect(asked).toEqual(['a,b', 'c'])
  })

  it('没登录不问', () => {
    const asked = likesServer(['a'])
    render([work('a')], false)
    expect(asked).toHaveLength(0)
  })

  it('等回答时点过的那件，以点的为准', async () => {
    let ready!: () => void
    likesServer(['a', 'b'], new Promise((resolve) => (ready = resolve)))
    const works = [work('a'), work('b')]
    const { result } = render(works)

    act(() => result.current.setMyLike('a', false))
    await act(async () => ready())

    await waitFor(() => expect(hearts(result, works)).toEqual([false, true]))
  })
})
