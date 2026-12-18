import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Page } from 'playwright';

export const CAPTCHA_REQUIRED = 'Проверка капчи не завершена. Откройте HH и повторите запуск';

const captchaFields = [
	'input[name="captcha"]', 'input[name="captchaText"]',
	'input[data-qa="account-captcha-input"]', '[data-qa="account-captcha-input"] input',
	'input[data-qa="captcha-input"]', '[data-qa="captcha-input"] input'
];
const challengeSelector = [
	...captchaFields, '[data-qa="account-captcha-picture"]',
	'[data-qa="captcha"]', 'iframe[src*="captcha"]'
].join(', ');
export const REFRESH_CAPTCHA = Symbol('refresh captcha');
const captchaPath = /\/captcha(?:\/|$)/i;

async function askInTerminal(image: string, signal: AbortSignal) {
	if (!process.stdin.isTTY) throw new Error('Для ввода капчи запустите скрипт в интерактивном терминале');
	console.log('Картинка капчи:', image);
	const terminal = createInterface({ input: process.stdin, output: process.stdout });
	try {
		return await terminal.question('Введите слова через один пробел и нажмите Enter: ', { signal });
	} finally {
		terminal.close();
	}
}

async function askForCaptcha(image: string, signal: AbortSignal) {
	if (process.platform !== 'darwin') return askInTerminal(image, signal);
	const dialog = fileURLToPath(new URL('../scripts/shared/captcha-dialog.swift', import.meta.url));
	try {
		const { stdout } = await promisify(execFile)('swift', [dialog, image], { signal });
		return stdout;
	} catch (error) {
		if (error.code === 3) return REFRESH_CAPTCHA;
		if (error.code !== 'ENOENT' && error.code !== 2) throw error;
		return askInTerminal(image, signal);
	}
}

export async function checkCaptcha(page: Page, ask: (image: string, signal: AbortSignal) => Promise<string | typeof REFRESH_CAPTCHA> = askForCaptcha): Promise<number> {
	const visibleChallenge = challengeSelector.split(', ').map(selector => selector + ':visible').join(', ');
	if (!captchaPath.test(new URL(page.url()).pathname) && !(await page.locator(visibleChallenge).count())) return 0;
	console.log('Сайт показал капчу. Жду ручного ввода.');

	const start = Date.now();
	const stop = new AbortController();
	const cancel = () => stop.abort();
	const timer = setTimeout(cancel, 300000);
	process.once('SIGINT', cancel);
	process.once('SIGTERM', cancel);
	const cleared = (timeout: number) => page.waitForFunction(selector => {
		if (/\/captcha(?:\/|$)/i.test(location.pathname)) return false;
		return !Array.from(document.querySelectorAll(selector)).some(element =>
			element.getClientRects().length && getComputedStyle(element).visibility === 'visible'
		);
	}, challengeSelector, { timeout, polling: 250 }).then(handle => handle.dispose());

	let directory: string | undefined;
	try {
		if (process.env.HEADLESS === '0') {
			await page.bringToFront();
			console.log('HH показал капчу. Введите слова с картинки в окне браузера и подтвердите.');
			const interrupted = new Promise<never>((_, reject) =>
				stop.signal.addEventListener('abort', () => reject(new Error(CAPTCHA_REQUIRED)), { once: true })
			);
			await Promise.race([interrupted, cleared(300000)]);
		} else {
			const pictureSelector = 'img[data-qa="account-captcha-picture"]:visible, img[data-qa="captcha-image"]:visible, img[src*="captcha"]:visible';
			const picture = page.locator(pictureSelector);
			const field = page.locator(captchaFields.map(selector => `${selector}:visible`).join(', '));
			directory = await mkdtemp(join(tmpdir(), 'hh-captcha-'));
			for (let attempt = 1; ; attempt++) {
				stop.signal.throwIfAborted();
				const image = join(directory, `captcha-${attempt}.png`);
				const loaded = await page.waitForFunction(selector => {
					const images = Array.from(document.querySelectorAll<HTMLImageElement>(selector));
					return images.some(img => img.getClientRects().length && img.complete && img.naturalWidth > 0);
				}, pictureSelector.replaceAll(':visible', ''), { timeout: 10000 });
				await loaded.dispose();
				await field.first().waitFor({ state: 'visible', timeout: 10000 });
				if (await picture.count() !== 1 || await field.count() !== 1) {
					throw new Error('Капча: не удалось однозначно найти картинку или поле. Для ввода в браузере используйте HEADLESS=0');
				}
				await field.focus({ timeout: 3000 });
				const shownSource = await picture.getAttribute('src');
				await picture.screenshot({ path: image, timeout: 3000 });
				const action = await ask(image, stop.signal);
				stop.signal.throwIfAborted();
				await page.bringToFront();
				if (!(await picture.isVisible()) || shownSource !== await picture.getAttribute('src', { timeout: 3000 })) {
					console.log('Капча изменилась во время ввода. Показываю актуальную картинку.');
					continue;
				}
				const form = field.locator('xpath=ancestor::form[1]');
				const modal = field.locator('xpath=ancestor::*[self::dialog or @role="dialog" or @data-qa="modal-overlay"][1]');
				const scope = await form.count() ? form : await modal.count() ? modal : page;
				if (action === REFRESH_CAPTCHA) {
					const refresh = scope.locator('[data-qa="captcha-renew-text"]:visible').first();
					if (!(await refresh.isVisible())) {
						console.warn('HH не показывает кнопку обновления капчи');
						continue;
					}
					const previous = await picture.getAttribute('src');
					await refresh.click({ timeout: 3000 });
					const updated = await page.waitForFunction(src => {
						const image = document.querySelector<HTMLImageElement>('img[data-qa="account-captcha-picture"], img[data-qa="captcha-image"], img[src*="captcha"]');
						return image && image.getAttribute('src') !== src && image.complete && image.naturalWidth > 0;
					}, previous, { timeout: 5000 }).catch(() => null);
					if (updated) await updated.dispose();
					else console.warn('Не удалось подтвердить обновление картинки HH');
					continue;
				}
				const answer = action.trim().replace(/\s+/gu, ' ');
				if (!answer) continue;
				await field.fill(answer, { timeout: 3000 });
				if (shownSource !== await picture.getAttribute('src')) {
					console.log('Капча изменилась во время ввода. Ответ не отправлен, показываю актуальную картинку.');
					continue;
				}
				const nativeSubmit = scope.locator('button[type="submit"]:visible, input[type="submit"]:visible');
				const verify = scope === page ? nativeSubmit : scope.getByRole('button', {
					name: /^(?:отправить|подтвердить|проверить)(?: (?:капчу|ответ))?$/i
				}).filter({ visible: true });
				await nativeSubmit.or(verify).first().waitFor({ state: 'visible', timeout: 10000 });
				const submit = await verify.count() ? verify : nativeSubmit;
				if (await submit.count() !== 1) {
					throw new Error('Капча: не удалось однозначно найти кнопку отправки. Для ввода в браузере используйте HEADLESS=0');
				}
				console.log(`Отправляю на проверку ответ на капчу. Попытка ${attempt}.`);
				await submit.click({ timeout: 3000, noWaitAfter: true });
				try {
					await cleared(5000);
					break;
				} catch (error) {
					if (error.name !== 'TimeoutError' || !(await picture.isVisible())) throw error;
					console.log('HH ещё показывает капчу. Проверьте новую картинку и повторите ввод.');
				}
			}
		}
	} catch (error) {
		if (!stop.signal.aborted) console.warn(error.message.split('\n')[0]);
		throw new Error(CAPTCHA_REQUIRED);
	} finally {
		clearTimeout(timer);
		process.off('SIGINT', cancel);
		process.off('SIGTERM', cancel);
		if (directory) await rm(directory, { recursive: true, force: true });
	}
	console.log('Капча пройдена, продолжаю.');
	return Date.now() - start;
}
