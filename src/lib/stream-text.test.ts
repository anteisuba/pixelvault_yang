import { describe, expect, it } from 'vitest'
import { streamMarkdown } from './stream-markdown'
import { nextUnit, TextPacer } from './stream-text'

describe('stream text', () => {
  it('waits for a full word or phrase, including punctuation', () => {
    expect(nextUnit('mid', 'word', false)).toBe(0)
    expect(nextUnit('mid air', 'word', false)).toBe(3)
    expect(nextUnit('光，影', 'word', false)).toBe(2)
    expect(nextUnit('あ。」', 'word', false)).toBe(3)
    expect(nextUnit('한글', 'word', false)).toBe(1)
    expect(nextUnit('👩‍💻', 'letter', false)).toBe('👩‍💻'.length)
    expect(nextUnit('半句话', 'phrase', false)).toBe(0)
    expect(nextUnit('半句话，下一句', 'phrase', false)).toBe(4)
    expect(nextUnit('半句话', 'phrase', true)).toBe(3)
  })
  it('releases a backlog across frames and drains even a large final burst within 300ms', () => {
    const pacer = new TextPacer(false)
    const text = '夜雨。'.repeat(400)
    pacer.receive(text.slice(0, 60), false, 0)
    const first = pacer.tick(16)
    expect(first.text.length).toBeGreaterThan(0)
    expect(first.text.length).toBeLessThan(10)
    pacer.receive(text.slice(0, 120), false, 25)
    const second = pacer.tick(32)
    expect(second.units[0].born).toBe(first.units[0].born)
    for (let now = 48; now <= 160; now += 16) pacer.tick(now)
    pacer.receive(text, true, 160)
    for (let now = 176; now < 448; now += 16) pacer.tick(now)
    expect(pacer.tick(448).text).toBe(text)
    expect(pacer.tick(1500).units).toEqual([])
    expect(pacer.active).toBe(false)
  })
  it('does not replay text that was already visible before a reconnect', () => {
    const pacer = new TextPacer(false)
    pacer.receive('晨光', false, 0)
    pacer.tick(64)
    pacer.tick(500)
    expect(pacer.active).toBe(false)
    pacer.receive('晨光落在窗边', false, 510)
    expect(pacer.tick(526).units[0].start).toBe(2)
    expect(pacer.tick(610).units.map((u) => u.start)).toEqual([2, 3, 4, 5])
    pacer.receive('晨光落在花上', true, 620)
    expect(pacer.tick(680).text).toBe('晨光落在花上')
  })
  it('writes long answers phrase by phrase and holds an unfinished phrase', () => {
    const pacer = new TextPacer(false)
    const settled = '前文说完了。'.repeat(40)
    pacer.receive(settled, false, 0)
    for (let now = 16; now <= 6000; now += 16) pacer.tick(now)
    pacer.receive(settled + '后面还有字', false, 6001)
    expect(pacer.tick(6100).text).toBe(settled)
    pacer.receive(settled + '后面还有字，', false, 6101)
    const frame = pacer.tick(6200)
    expect(frame.text).toBe(settled + '后面还有字，')
    expect(frame.units.at(-1)?.effect).toBe('soft')
  })
  it('settles code, numbers and URLs letter by letter', () => {
    for (const data of [
      '3.14',
      '1,000',
      'https://a.b',
      '\x60x.y\x60',
      '| A | B |',
      '\x60\x60\x60js\nconst x=1',
    ]) {
      const p = new TextPacer(false)
      p.receive(data, false, 0)
      expect(p.tick(16).units[0]).toMatchObject({
        effect: 'decode',
        start: 0,
        end: 1,
      })
    }
  })
  it('repairs only transient Markdown and delays incomplete block starts', () => {
    expect(streamMarkdown('正文 **')).toBe('正文 ')
    expect(streamMarkdown('**光线*')).toBe('**光线**')
    expect(streamMarkdown('*光线')).toBe('*光线*')
    expect(streamMarkdown('\x60x')).toBe('\x60x\x60')
    expect(streamMarkdown('\x60\x60\x60js\nx')).toBe('')
    expect(streamMarkdown('\x60\x60\x60js\nx\n')).toContain('x')
    expect(streamMarkdown('| A | B')).toBe('')
    expect(streamMarkdown('| A | B |\n')).toBe('| A | B |\n| --- | --- |')
  })
})
