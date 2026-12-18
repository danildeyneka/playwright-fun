import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Page, Request } from 'playwright';
import { chromium } from 'playwright';
import { AUTO_HIDE_VACANCY, VACANCIES_LIST, VACANCIES_LIST_ZARPLATA } from '../../params.ts';
import { checkAuth } from '../../src/checkAuth.ts';
import { checkEnv } from '../../src/checkEnv.ts';
import { getTimeStamp } from '../../src/getTimeStamp.ts';
import { getVacanciesList } from '../../src/getVacanciesList.ts';
import { CAPTCHA_REQUIRED, checkCaptcha } from '../../src/captcha.ts';
import { respondOnVacancy } from '../../src/respondOnVacancy.ts';
import { LIMIT_EXCEEDED, STATUSES } from '../../src/types.ts';
import type { VacancyData, VacancyResponse } from '../../src/types.ts';

const blacklistPath = /blacklist|hidden[/_-]?vacanc|hide[/_-]?vacanc/i;

function isBlacklistRequest(request: Request, vacancy: URL) {
	if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method()) ||
		!['document', 'xhr', 'fetch'].includes(request.resourceType())) return false;
	const url = new URL(request.url());
	if (!blacklistPath.test(url.pathname)) return false;
	const domain = /(?:^|\.)(hh\.ru|zarplata\.ru)$/.exec(vacancy.hostname)?.[1];
	return url.origin === vacancy.origin || Boolean(domain && url.protocol === 'https:' && !url.port &&
		(url.hostname === domain || url.hostname.endsWith('.' + domain)));
}

async function hideVacancy(page: Page, vacancy: string, trace: (message: string) => void) {
	if (!AUTO_HIDE_VACANCY) return;
	const vacancyUrl = new URL(vacancy);
	const add = page.locator('[data-qa="vacancy__blacklist-menu-add-vacancy"]:visible').first();
	const restoreLabel = /^(?:показать|восстановить) (?:эту )?вакансию$/i;
	const remove = page.locator('[data-qa="vacancy__blacklist-menu-remove-vacancy"]:visible')
		.or(page.getByRole('button', { name: restoreLabel }))
		.or(page.getByRole('menuitem', { name: restoreLabel })).first();
	const openMenu = async () => {
		await page.goto(vacancy, { waitUntil: 'domcontentloaded', timeout: 15000 });
		await checkCaptcha(page);
		await page.locator('[data-qa="vacancy__more-actions"]:visible').first().click({ timeout: 3000 });
		await add.or(remove).first().waitFor({ timeout: 3000 });
	};
	try {
		trace('Открываю меню карточки для скрытия.');
		await openMenu();
		if (await remove.isVisible()) {
			trace('Вакансия уже скрыта. В меню доступно восстановление.');
			return;
		}
		for (let attempt = 1; attempt <= 2; attempt++) {
			const pending = page.waitForResponse(response => isBlacklistRequest(response.request(), vacancyUrl),
				{ timeout: 5000 }).catch(error => {
				if (error.name !== 'TimeoutError') throw error;
				return null;
			});
			trace(`Нажимаю «Скрыть вакансию». Попытка ${attempt}.`);
			const [, response] = await Promise.all([add.click({ timeout: 3000 }), pending]);
			if (response) await response.finished();
			else trace('Ответ сервера на скрытие не получен за 5 секунд.');
			await checkCaptcha(page);
			trace('Проверяю, сохранилось ли скрытие после повторного открытия карточки.');
			await openMenu();
			if (await remove.isVisible()) {
				trace('Скрытие подтверждено. В меню доступно восстановление.');
				return;
			}
		}
		trace('Скрытие не подтверждено. В меню по-прежнему доступно «Скрыть вакансию».');
	} catch (error) {
		if (error.message === CAPTCHA_REQUIRED) throw error;
		trace(`Сбой при скрытии. ${error.message.split('\n')[0]}`);
	}
}

export async function run(isZarplataRu = false) {
	checkEnv(isZarplataRu);
	const site = isZarplataRu ? 'zp' : 'hh';
	const maxAttempts = Number(process.env.MAX_ATTEMPTS ?? 200);
	if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 200) {
		console.error('MAX_ATTEMPTS должен быть целым числом от 1 до 200');
		process.exitCode = 1;
		return;
	}

	const manualVacancies: VacancyData[] = [];
	const directory = path.join(process.cwd(), 'manual');
	const output = path.join(directory, `${site}-list-${getTimeStamp()}-${randomUUID()}.json`);
	let success = 0;
	let attempts = 0;
	const stopping = new AbortController();
	const stop = () => stopping.abort();
	const seen = new Set<string>();
	const browser = await chromium.launch({
		headless: process.env.HEADLESS !== '0', handleSIGINT: false, handleSIGTERM: false
	});
	process.on('SIGINT', stop);
	process.on('SIGTERM', stop);
	try {
		const context = await browser.newContext({
			storageState: `${site}-state.json`,
			viewport: { width: 1366, height: 768 }
		});
		const searchPage = await context.newPage();
		await checkAuth(searchPage, isZarplataRu);
		search: for (let i = 0; i < 3 && !stopping.signal.aborted; i++) {
			const url = new URL(isZarplataRu ? VACANCIES_LIST_ZARPLATA : VACANCIES_LIST);
			url.searchParams.set('items_on_page', '100');
			url.searchParams.set('page', String(i));
			await searchPage.goto(url.toString(), { waitUntil: 'domcontentloaded', timeout: 30000 });
			await checkCaptcha(searchPage);
			const vacancies = await getVacanciesList(searchPage, isZarplataRu);
			await checkCaptcha(searchPage);
			if (!vacancies.length) console.log('На этой странице нет подходящих вакансий');

			for (const vacancy of vacancies) {
				if (stopping.signal.aborted || attempts >= maxAttempts) break search;
				const key = new URL(vacancy).pathname;
				if (seen.has(key)) continue;
				if (attempts) {
					try {
						await delay(15_000, undefined, { signal: stopping.signal });
					} catch (error) {
						if (stopping.signal.aborted) break search;
						throw error;
					}
				}
				if (stopping.signal.aborted) break search;
				seen.add(key);
				attempts++;
				console.log(`Проверяю вакансию ${attempts}: ${vacancy}`);
				const page = await context.newPage();
				const vacancyUrl = new URL(vacancy);
				const started = Date.now();
				const trace = (message: string) => console.log(`[${vacancyUrl.pathname} +${((Date.now() - started) / 1000).toFixed(1)}с] ${message}`);
				try {
					let response: VacancyResponse | undefined;
					let limitError: Error | undefined;
					try {
						await page.goto(vacancy, { waitUntil: 'domcontentloaded', timeout: 15000 });
						if (stopping.signal.aborted) break search;
						response = await respondOnVacancy(page, trace);
					} catch (error) {
						trace(`Обработка прервана. ${error.message.split('\n')[0]}`);
						if (error.message === CAPTCHA_REQUIRED) throw error;
						if (error.message === LIMIT_EXCEEDED) limitError = error;
					}
					if (response?.data) {
						manualVacancies.push(response.data);
						await fs.mkdir(directory, { recursive: true });
						await fs.writeFile(output + '.tmp', JSON.stringify(manualVacancies, null, 2), 'utf8');
						await fs.rename(output + '.tmp', output);
					} else if (response?.status === STATUSES.VIEWED) {
						console.log('Отклик уже просмотрен или ранее отправлен:', vacancy);
					} else if (response?.status === STATUSES.SUCCESS) {
						success++;
						console.log(`Успешных откликов: ${success}.`);
					} else if (response) {
						console.warn('Нет подтверждения отправки сопроводительного:', vacancy);
					}
					await hideVacancy(page, vacancy, trace);
					if (limitError) throw limitError;
				} finally {
					await Promise.all(context.pages().filter(tab => tab !== searchPage).map(tab =>
						tab.close().catch(error => console.warn('Ошибка закрытия вкладки:', error.message))
					));
				}
			}
		}
	} finally {
		process.off('SIGINT', stop);
		process.off('SIGTERM', stop);
		await browser.close();
		console.log(`Откликов с подтверждением: ${success}. Проверено вакансий: ${attempts}.`);
		if (manualVacancies.length) console.log('Файл для ручного отклика:', output);
	}
}
