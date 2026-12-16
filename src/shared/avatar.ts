import { EXPRESSIONS, SHAPES } from '@meowsora/bloub'
import { z } from 'zod'

type Avatar = z.infer<typeof avatar>

const avatar = z.object({
  shape: z.enum(SHAPES.map(({ id }) => id)),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  flat: z.boolean(),
  face: z.enum(EXPRESSIONS.map(({ id }) => id)),
  photo: z.string().startsWith('data:image/').max(1000000).optional(),
})

const avatarColors = [
  '#f35151',
  '#f78d36',
  '#f4bc22',
  '#91cd30',
  '#24bd68',
  '#14b6b0',
  '#36a5f2',
  '#4385fe',
  '#5766ec',
  '#9857ed',
  '#ed5abb',
  '#f27ba5',
  '#34479c',
  '#8f324e',
  '#8b5e3c',
  '#d6b98c',
  '#8b939f',
]

function randomAvatar(): Avatar {
  function pick<T>(choices: readonly T[]): T {
    return choices[Math.floor(Math.random() * choices.length)]
  }

  return {
    color: pick(avatarColors),
    shape: pick(SHAPES).id,
    face: pick(['happy', 'neutral', 'curious', 'attentive', 'proud']),
    flat: false,
  }
}

export { avatar, avatarColors, randomAvatar }
export type { Avatar }
