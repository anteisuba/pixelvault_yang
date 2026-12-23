// Both the offline desk and the built-in assistant use these exact exercises.
/** @param {typeof import('./anime-styles.json')[number]} style */
export function stylePrompts(style) {
  const { zh, tags, art, motion, camera, end, avoid } = style
  const shot =
    '一名系围巾、背挎包的成年女信使站在步行桥左侧，一架纸飞机从右侧飞来'
  return {
    nai: [
      `1girl, solo, bridge, paper airplane, reaching, wind, ${tags}`,
      'woman, courier, scarf, messenger bag, looking to the side, outstretched hand',
      `text, watermark, extra arms, extra fingers, multiple views, ${avoid}`,
    ],
    gpt: [
      `画一幅横向 16:9 的${zh}单幅插画，${camera}。${shot}。定格在她的手指刚碰到折痕的瞬间，指尖和纸翼之间的接触点最清晰，右侧留出飞行轨迹。\n${art}。保持人物和纸飞机的轮廓可分辨，画面不加字。`,
    ],
    kling: [
      `用${zh}画法拍一个连续镜头，${camera}。${shot}。镜头始终留在她面朝的一侧。\n${motion}。她伸手接住飞机，纸翼被指尖轻轻压弯。${end}。\n${art}。从起势到收势，围巾、挎包和纸飞机的造型一致。`,
    ],
    seedance: [
      `6 秒动画，${zh}。${art}。\n0–2 秒 · ${camera}。${shot}，目光跟住纸尖。\n2–4 秒 · ${motion}。纸翼触到她的手指，折痕轻弯，传来一声短促的纸响。\n4–6 秒 · 她拿稳纸飞机。${end}。风声渐弱。\n全程保持从右向左的飞行方向，动作只发生一次。`,
    ],
  }
}
