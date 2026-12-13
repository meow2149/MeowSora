import { test, expect } from './fixtures'

test.use({ locale: 'zh-Hans-CN' })

test('follows the system, switches language live and keeps an explicit preference after restart', async ({
  desktop,
}) => {
  let { app, page: p } = desktop

  function button(name: string) {
    return p.getByRole('button', { name, exact: true })
  }

  function select(name: string) {
    return p.getByRole('combobox', { name, exact: true })
  }

  function option(name: string) {
    return p.getByRole('option', { name, exact: true })
  }

  function menus() {
    return app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.map((i) => i.label))
  }

  await expect(button('设置')).toBeVisible()
  await expect(button('助手')).toHaveAttribute('aria-current', 'page')
  await expect(p.locator('html')).toHaveAttribute('lang', 'zh-CN')
  expect(await menus()).toContain('文件')
  await p.getByLabel('消息', { exact: true }).fill('hello 世界')
  await button('设置').click()
  await expect(select('语言')).toHaveText('跟随系统')
  await select('语言').click()
  await expect(p.getByRole('option')).toHaveCount(3)
  await option('English').click()
  await expect(select('Language')).toHaveText('English')
  expect(await menus()).toContain('File')
  await p.keyboard.press('Escape')
  await expect(p.getByLabel('Message', { exact: true })).toHaveValue('hello 世界')
  ;({ app, page: p } = await desktop.restart())
  await button('Settings').click()
  await expect(select('Language')).toHaveText('English')
  await select('Language').click()
  await option('简体中文').click()
  await expect(select('语言')).toHaveText('简体中文')
  await select('语言').click()
  await option('跟随系统').click()
  await expect(select('语言')).toHaveText('跟随系统')

  const settings = p.getByRole('main', { name: '设置' })

  await settings.getByRole('button', { name: '模型服务' }).click()
  await button('兼容 OpenAI 的 API').click()
  await expect(select('认证方式')).toBeVisible()
  await settings.getByRole('button', { name: '返回', exact: true }).click()
  await expect(p.getByPlaceholder('搜索模型服务')).toBeVisible()
  await p.keyboard.press('Escape')
  await button('新建').click()
  await p.getByRole('menuitem', { name: '新建助手' }).click()
  await expect(p.getByPlaceholder('助手名称')).toBeFocused()
})
