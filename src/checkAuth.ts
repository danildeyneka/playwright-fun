import type { Page } from 'playwright';
import { getSiteLink } from '../scripts/shared/getSiteLink.ts';
import { checkCaptcha } from './captcha.ts';

export async function checkAuth(page: Page, isZarplataRu?: boolean) {
	await page.goto(`${getSiteLink(isZarplataRu)}/profile/me`, {
		waitUntil: 'domcontentloaded',
		timeout: 15000
	});
	await checkCaptcha(page);
	try {
		await page.locator('[data-qa="profileAndResumes-button"]').first().waitFor({
			state: 'visible', timeout: 5000
		});
	} catch {
		if (await checkCaptcha(page)) {
			return checkAuth(page, isZarplataRu);
		}
		throw new Error(`Ошибка авторизации. Запустите npm run renew-cookie${isZarplataRu ? '-zp' : ''}`);
	}
	console.log('Вы успешно авторизованы!');
}
