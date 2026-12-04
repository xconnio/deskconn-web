// The browser half of deskconn-share's `make e2e-stack`: runs the steps it's given in headless
// Chrome and prints what each page ended up showing. The checks are made by the caller.
//
//   node tests/e2e/browser.mjs '<json: {steps: [...]}>'
//
// A step: {name, url, login?, click?, saveAs?, waitText?}. login is put where the site keeps a
// signed-in user's key; click is a button's name, or the names of buttons clicked in turn (into a
// shared folder, then a file); saveAs saves the download the last click starts.
import { chromium } from 'playwright-core'

const { steps } = JSON.parse(process.argv[2])
const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  headless: true,
})
const results = []
for (const step of steps) {
  const context = await browser.newContext({ acceptDownloads: true })
  if (step.login) {
    await context.addInitScript((login) => localStorage.setItem('deskconn-share-login', login), JSON.stringify(step.login))
  }
  const page = await context.newPage()
  const console = []
  page.on('console', (m) => (process.env.E2E_DEBUG || m.type() === 'error') && console.push(`${m.type()}: ${m.text()}`))
  if (process.env.E2E_DEBUG) {
    page.on('response', (r) => r.url().includes('/_dl/') && console.push(`response ${r.url()} ${r.status()} sw=${r.fromServiceWorker()}`))
  }
  const result = { name: step.name }
  try {
    await page.goto(step.url)
    const clicks = [step.click ?? []].flat()
    for (const [i, name] of clicks.entries()) {
      const button = page.getByRole('button', { name })
      await button.waitFor({ timeout: 30_000 })
      if (step.saveAs && i === clicks.length - 1) {
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), button.click()])
        await download.saveAs(step.saveAs)
        result.filename = download.suggestedFilename()
      } else {
        await button.click()
      }
    }
    if (step.waitText) await page.getByText(step.waitText).first().waitFor({ timeout: 30_000 })
  } catch (err) {
    result.error = String(err).split('\n')[0]
  }
  result.text = await page.locator('main').innerText().catch(() => '')
  if (process.env.E2E_DEBUG) {
    result.controlled = await page.evaluate(() => !!navigator.serviceWorker.controller).catch((e) => String(e))
  }
  result.console = console
  results.push(result)
  await context.close()
}
await browser.close()
process.stdout.write(JSON.stringify(results))
