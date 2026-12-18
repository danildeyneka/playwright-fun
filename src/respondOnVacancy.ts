import type { Page } from 'playwright';
import { COVER_LETTER } from '../params.ts';
import { sleep } from './sleep.ts';
import { LIMIT_EXCEEDED, STATUSES } from './types.ts';
import type { VacancyResponse } from './types.ts';

import { checkCaptcha } from './captcha.ts';

const inputSelector = '[data-qa="textarea-native-wrapper"] textarea:visible, textarea.vacancy-response-popup-form-letter-input:visible, textarea[name="letter"]:visible';
const successSelector = '[data-qa="responded-success"]:visible, [data-qa="vacancy-response-link-view-topic"]:visible';
const toggleSelector = '[data-qa="vacancy-response-letter-toggle"]';
const modalSelector = 'dialog:visible, [role="dialog"]:visible, [data-qa="modal-overlay"]:visible';
const questionnairePath = /\/[^/]*questionnaire[^/]*(?:\/|$)/i;
const answerSelector = ':is(textarea, input:not([type="hidden"]), select)[name^="answer" i]:visible, ' +
	'[data-qa*="task-question"] :is(textarea, input:not([type="hidden"]), select, [role="radio"]):visible';
const questionnaireTitle = /^(?:вопросы работодателя|анкета работодателя)[.!:]?$|^ответьте на вопросы (?:работодателя|анкеты)(?:[.!:\s]|$)/i;

function letterAttachment(page: Page) {
	const label = /(?:приложите|приложить|прикрепите|прикрепить|добавить) сопроводительное(?: письмо)?/i;
	return page.locator('[data-qa="responded-success-attach-cover-letter"]:visible, [data-qa="responded-success-attach-cover-letter-text"]:visible')
		.or(page.getByRole('button', { name: label }))
		.or(page.getByRole('link', { name: label }))
		.or(page.getByText(/^(?:приложите|приложить|прикрепите|прикрепить|добавить) сопроводительное(?: письмо)?[.!…]?$/i).filter({ visible: true }))
		.and(page.locator(`:not(${toggleSelector}, ${toggleSelector} *)`)).first();
}

async function closeResponseDialog(page: Page) {
	const dialog = page.locator(modalSelector);
	if (await dialog.count()) {
		const close = dialog.locator('[data-qa="modal-close-button"]:visible, button[aria-label="Закрыть"]:visible').first();
		if (await close.isVisible()) {
			await close.click({ timeout: 1500 }).catch(() => page.keyboard.press('Escape'));
		} else {
			await page.keyboard.press('Escape');
		}
	}
}

export async function respondOnVacancy(page: Page, trace: (message: string) => void = () => {}): Promise<VacancyResponse> {
	await page.waitForLoadState('domcontentloaded');
	await checkCaptcha(page);
	const pageUrl = page.url();
	const text = async (selector: string) =>
		(await page.locator(selector).first().textContent({ timeout: 700 }).catch(() => '')) ?? '';
	const [position, salary, experience, format, description] = await Promise.all([
		text('h1'),
		text('div.vacancy-title span'),
		text('[data-qa="work-experience-text"]'),
		text('[data-qa="work-formats-text"]'),
		text('div.vacancy-description')
	]);
	const manual = (questionnaire: string): VacancyResponse => ({
		status: STATUSES.FAILURE,
		data: { link: pageUrl, questionnaire, position, salary, experience, isRemote: /удал[её]нно/i.test(format) }
	});
	const failure = { status: STATUSES.FAILURE };
	const responseBtn = page.locator(
		'[data-qa="vacancy-response-link-top"]:visible, [data-qa="vacancy-response-link-bottom"]:visible, [data-qa="vacancy-view-link-reply"]:visible'
	).first();
	const viewed = page.getByText(/^отклик просмотрен$/i).filter({ visible: true }).first();
	const letterAction = letterAttachment(page).or(page.locator(`${toggleSelector}:visible`)).first();
	const alreadyViewed = await viewed.isVisible();
	if (alreadyViewed && !(await letterAction.isVisible())) {
		trace('Найден статус «Отклик просмотрен». Кнопка прикрепления письма недоступна.');
		await closeResponseDialog(page);
		return { status: STATUSES.VIEWED };
	}
	const canApply = await responseBtn.isVisible();
	if (!canApply && !(await letterAction.isVisible())) {
		trace('На карточке не найдены кнопки отклика и прикрепления письма.');
		return failure;
	}
	if (canApply && /тестов(?:ое|ого)\s+задани/i.test(description)) {
		trace('Упоминание тестового задания в описании. Карточка отнесена к ручной обработке.');
		return manual(pageUrl);
	}

	const existingPages = new Set(page.context().pages());
	const origin = new URL(pageUrl).origin;

	await sleep();
	const applying = canApply && !alreadyViewed && !(await letterAction.isVisible());
	if (applying) {
		trace('Нажимаю «Откликнуться».');
		await responseBtn.click({ timeout: 3000 });
	} else {
		trace('На карточке доступно прикрепление сопроводительного.');
	}
	let confirmedRelocation = false;
	let openedLetter: 'toggle' | 'attachment' | undefined;
	let sent = false;
	let submittedAt = 0;
	let responsePage = page;
	let responseSettled = false;
	let waitingFor = 'форму отклика или прикрепления письма';
	for (let deadline = Date.now() + 8000; Date.now() < deadline;) {
		responseSettled = false;
		if (responsePage.isClosed()) responsePage = page;
		for (const candidate of [page, ...page.context().pages().filter(tab => !existingPages.has(tab))]) {
			if (candidate.isClosed()) continue;
			if (candidate !== page && new URL(candidate.url()).origin !== origin) continue;
			deadline += await checkCaptcha(candidate);
			if (candidate.isClosed()) continue;
			const url = new URL(candidate.url());
			const responseForm = /^\/applicant\/vacancy_response\/?$/i.test(url.pathname);
			if (questionnairePath.test(url.pathname) || await candidate.locator(answerSelector).count() ||
				(responseForm && await candidate.getByText(questionnaireTitle).filter({ visible: true }).first().isVisible())) {
				trace(`Обнаружена анкета работодателя на ${url.hostname}${url.pathname}. Записываю для ручной обработки.`);
				return manual(candidate.url());
			}
			if (responsePage === page && candidate !== page && url.origin === origin &&
				(responseForm || await letterAttachment(candidate).isVisible())) {
				trace('Продолжаю на странице отклика в новой вкладке.');
				responsePage = candidate;
			}
		}
		if (responsePage.isClosed()) continue;
		if (await responsePage.locator('[data-qa="vacancy-response-limit-exceeded"]:visible').count()) {
			throw new Error(LIMIT_EXCEEDED);
		}

		const relocation = responsePage.locator('[data-qa="relocation-warning-confirm"]:visible').first();
		const input = responsePage.locator(inputSelector).first();
		const modalInput = responsePage.locator(modalSelector).locator('textarea:visible, [contenteditable="true"]:visible');
		const attach = letterAttachment(responsePage);
		const toggle = responsePage.locator(`${toggleSelector}:visible`).first();
		const editor = (applying || openedLetter) && await modalInput.count() === 1 ? modalInput :
			await input.isVisible() ? input : openedLetter && !sent ? responsePage.locator('textarea:visible') : null;
		const editorCount = await editor?.count();
		const attachVisible = await attach.isVisible();
		if (!confirmedRelocation && await relocation.isVisible()) {
			trace('Подтверждаю предупреждение о регионе.');
			await relocation.click({ timeout: 2000 });
			confirmedRelocation = true;
		} else if (!sent && editor && editorCount) {
			if (editorCount !== 1) {
				waitingFor = 'однозначно определяемое поле письма';
				await sleep();
				continue;
			}
			const dialog = editor.locator('xpath=ancestor::*[self::dialog or @role="dialog" or @data-qa="modal-overlay"][1]');
			const form = editor.locator('xpath=ancestor::form[1]');
			const scope = await form.count() ? form : dialog;
			const submitSelector = '[data-qa="vacancy-response-letter-submit"]:visible, [data-qa="vacancy-response-submit-popup"]:visible';
			const scopedSubmit = scope.locator(submitSelector + ', button[type="submit"]:visible')
				.or(scope.getByRole('button', { name: /^(?:отправить(?: (?:письмо|сопроводительное(?: письмо)?))?|прикрепить(?: сопроводительное(?: письмо)?)?|откликнуться)$/i })).first();
			const sendLetter = await scopedSubmit.isVisible() ? scopedSubmit : responsePage.locator(submitSelector).first();
			if (!(await sendLetter.isVisible())) {
				waitingFor = 'кнопку отправки в форме письма';
				await sleep();
				continue;
			}
			trace('Поле и кнопка найдены. Заполняю письмо.');
			await editor.fill(COVER_LETTER, { timeout: 2500 });
			await sleep();
			const captchaWait = await checkCaptcha(responsePage);
			if (captchaWait) {
				deadline += captchaWait;
				continue;
			}
			trace(openedLetter === 'attachment' ? 'Нажимаю отправку письма из отдельной формы.' : 'Нажимаю отправку формы с заполненным письмом.');
			await sendLetter.click({ timeout: 2500 });
			waitingFor = 'закрытие формы и статус отклика после отправки';
			submittedAt = Date.now();
			sent = true;
			deadline = Date.now() + 5000;
		} else if (openedLetter !== 'attachment' && (!openedLetter || sent) && attachVisible && !editorCount) {
			trace('Нажимаю «Прикрепить сопроводительное».');
			await attach.click({ timeout: 6000, noWaitAfter: true });
			openedLetter = 'attachment';
			sent = false;
			waitingFor = 'поле после открытия формы сопроводительного';
			deadline = Date.now() + 5000;
		} else if (!sent && !openedLetter && await toggle.isVisible()) {
			trace('Открываю поле сопроводительного в форме отклика.');
			await toggle.click({ timeout: 6000, noWaitAfter: true });
			openedLetter = 'toggle';
			waitingFor = 'поле после открытия формы сопроводительного';
			deadline = Date.now() + 5000;
		} else if (sent && !editorCount && !(await modalInput.count()) && !attachVisible && Date.now() - submittedAt >= 1000) {
			const status = responsePage.locator(successSelector).or(responsePage.getByText(/^(?:резюме доставлено|отклик просмотрен)[.!]?$/i).filter({ visible: true })).first();
			const letterConfirmed = responsePage.getByText(/^сопроводительное письмо (?:отправлено|добавлено|прикреплено)[.!]?$/i).filter({ visible: true }).first();
			const hasLetterConfirmation = await letterConfirmed.isVisible();
			responseSettled = hasLetterConfirmation || await status.isVisible();
			if (hasLetterConfirmation || (openedLetter === 'attachment' && responseSettled)) break;
		}
		await sleep();
	}
	if (responseSettled && !responsePage.isClosed() && !(await letterAttachment(responsePage).isVisible())) {
		trace('Форма письма закрылась. На странице отображается статус отклика.');
		await closeResponseDialog(responsePage);
		return { status: applying ? STATUSES.SUCCESS : STATUSES.VIEWED };
	}
	const url = new URL(responsePage.url());
	trace(`Истекло время ожидания. Последний шаг ждал ${waitingFor}. Страница ${url.hostname}${url.pathname}.`);
	return manual(responsePage.url());
}
