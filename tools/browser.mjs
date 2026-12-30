// The browser an app's tests run in: Playwright's own Chromium, or the one `CHROMIUM` names.
import { chromium } from 'playwright'

export const browser = () => chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {})
