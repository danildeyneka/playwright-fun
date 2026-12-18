import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { checkCaptcha, REFRESH_CAPTCHA } from '../src/captcha.ts';
import { COVER_LETTER } from '../params.ts';
import { respondOnVacancy } from '../src/respondOnVacancy.ts';

test('vacancy response flows', async t => {
	const browser = await chromium.launch();
	t.after(() => browser.close());
	const context = await browser.newContext();
	await context.route('**/*', route => route.fulfill({
		contentType: 'text/html',
		body: '<h1>Frontend</h1>',
	}));
	const page = await context.newPage();
	const url = 'https://fixture.test/vacancy/1';
	const button = '<button data-qa="vacancy-response-link-top">Apply</button>';
	const form = '<div data-qa="textarea-native-wrapper"><textarea></textarea></div>' +
		'<button data-qa="vacancy-response-submit-popup">Send</button>';
	async function setup(html: string) {
		await page.goto(url);
		await page.setContent('<h1>Frontend</h1>' + html);
	}

	await t.test('sends the letter when the form opens directly or via an extra button', async () => {
		for (const extra of [false, true]) {
			await setup(button);
			await page.evaluate(({ form, extra }) => {
				const open = () => {
					document.body.innerHTML = form;
					document.querySelector('button').onclick = () => {
						document.body.dataset.sent = document.querySelector('textarea').value;
						document.body.innerHTML = '<div role="dialog" data-qa="responded-success">' +
							'<button data-qa="modal-close-button">Close</button></div>';
						document.querySelector('button').onclick = () => document.querySelector('[role="dialog"]').remove();
					};
				};
				document.querySelector('button').onclick = () => {
					if (!extra) return open();
					document.body.innerHTML = '<button data-qa="responded-success-attach-cover-letter-text">Letter</button>';
					document.querySelector('button').onclick = open;
				};
			}, { form, extra });
			assert.equal((await respondOnVacancy(page)).status, 'success');
			assert.equal(await page.getByRole('dialog').count(), 0);
			assert.equal(await page.locator('body').getAttribute('data-sent'), COVER_LETTER.replace(/\r\n/g, '\n'));
		}
	});

	await t.test('attaches the letter when HH requests it after the first submit', async () => {
		await setup(button);
		await page.evaluate(form => {
			const open = (retry: boolean) => {
				document.body.innerHTML = form;
				document.querySelector('button').onclick = () => {
					if (retry) {
						document.body.dataset.sent = document.querySelector('textarea').value;
						document.body.innerHTML = '<p>Отклик просмотрен</p>';
					} else {
						document.body.innerHTML = '<button>Приложите сопроводительное</button>';
						document.querySelector('button').onclick = () => open(true);
					}
				};
			};
			document.querySelector('button').onclick = () => open(false);
		}, form);
		assert.equal((await respondOnVacancy(page)).status, 'success');
		assert.equal(await page.locator('body').getAttribute('data-sent'), COVER_LETTER.replace(/\r\n/g, '\n'));
	});

	await t.test('sends a plain letter form opened directly by the apply button', async () => {
		await setup(button + `<template><div role="dialog"><textarea></textarea>
			<button onclick="document.body.dataset.sent = this.previousElementSibling.value;
				document.body.innerHTML = '<p data-qa=responded-success>Отклик отправлен</p>'">Откликнуться</button>
			</div></template>`);
		await page.getByRole('button').evaluate(apply => {
			apply.addEventListener('click', () => apply.replaceWith(document.querySelector('template').content.cloneNode(true)));
		});
		assert.equal((await respondOnVacancy(page)).status, 'success');
		assert.equal(await page.locator('body').getAttribute('data-sent'), COVER_LETTER.replace(/\r\n/g, '\n'));
	});

	await t.test('opens a post-response attachment after using the initial letter toggle', async () => {
		await setup(button);
		await page.getByRole('button').evaluate(apply => {
			apply.addEventListener('click', () => {
				document.body.innerHTML = '<button data-qa="vacancy-response-letter-toggle">Добавить сопроводительное</button>';
				document.querySelector('button').onclick = () => {
					document.body.innerHTML = '<textarea name="letter"></textarea><button data-qa="vacancy-response-submit-popup">Откликнуться</button>';
					document.querySelector('button').onclick = () => {
						document.body.innerHTML = '<p data-qa="responded-success">Отклик отправлен</p><button>Прикрепить сопроводительное</button>';
						document.querySelector('button').onclick = () => {
							document.body.innerHTML = '<div role="dialog"><textarea></textarea><button>Отправить письмо</button></div>';
							document.querySelector('button').onclick = () => {
								document.body.dataset.sent = document.querySelector('textarea').value;
								document.body.innerHTML = '<p data-qa="responded-success">Отклик отправлен</p>';
							};
						};
					};
				};
			});
		});
		assert.equal((await respondOnVacancy(page)).status, 'success');
		assert.equal(await page.locator('body').getAttribute('data-sent'), COVER_LETTER.replace(/\r\n/g, '\n'));
	});

	await t.test('sends a letter from a link and a dialog without data-qa attributes', async () => {
		await setup('<a href="#" aria-label="Приложить сопроводительное письмо к отклику">Письмо</a>');
		await page.getByRole('link').evaluate(link => {
			link.addEventListener('click', event => {
				event.preventDefault();
				document.body.innerHTML = '<div role="dialog"><textarea></textarea><button>Отправить письмо</button></div>';
				document.querySelector('button').onclick = () => {
					document.body.dataset.sent = document.querySelector('textarea').value;
					document.body.innerHTML = '<p>Отклик просмотрен</p>';
				};
			});
		});
		assert.equal((await respondOnVacancy(page)).status, 'viewed');
		assert.equal(await page.locator('body').getAttribute('data-sent'), COVER_LETTER.replace(/\r\n/g, '\n'));
	});

	await t.test('attaches a letter in a modal overlay with a plain textarea', async () => {
		await setup('<button>Прикрепить сопроводительное</button><textarea aria-label="Заметки"></textarea>');
		await page.getByRole('button').evaluate(button => {
			button.onclick = () => {
				document.body.insertAdjacentHTML('beforeend', '<div data-qa="modal-overlay"><textarea></textarea>' +
					'<button type="submit">Прикрепить</button></div>');
				const modal = document.querySelector('[data-qa="modal-overlay"]');
				modal.querySelector('button').onclick = () => {
					document.body.dataset.sent = modal.querySelector('textarea').value;
					document.body.innerHTML = '<p>Отклик просмотрен</p>';
				};
			};
		});
		assert.equal((await respondOnVacancy(page)).status, 'viewed');
		assert.equal(await page.locator('body').getAttribute('data-sent'), COVER_LETTER.replace(/\r\n/g, '\n'));
	});

	await t.test('closes an already viewed response without submitting it again', async () => {
		await setup(button + '<div role="dialog"><p>Отклик просмотрен</p>' +
			'<button aria-label="Закрыть">Close</button></div>');
		await page.getByRole('button', { name: 'Закрыть' }).evaluate(button => {
			button.addEventListener('click', () => button.closest('[role="dialog"]').remove());
		});
		assert.equal((await respondOnVacancy(page)).status, 'viewed');
		assert.equal(await page.getByRole('dialog').count(), 0);
	});

	const fullForm = new URL('/applicant/vacancy_response?vacancyId=1', url).href;
	await t.test('attaches the letter on the delivered response opened in a new tab', async () => {
		const delivered = new URL('/applicant/negotiations/1', url).href;
		await context.route(delivered, route => route.fulfill({
			contentType: 'text/html; charset=utf-8',
			body: `<h1>Резюме доставлено</h1><button id="attach">Приложить сопроводительное письмо</button>
				<dialog><form><textarea name="letter"></textarea><button>Отправить</button></form></dialog>
				<script>
					const dialog = document.querySelector('dialog');
					attach.onclick = () => dialog.showModal();
					dialog.querySelector('form').onsubmit = event => {
						event.preventDefault();
						document.body.dataset.sent = event.currentTarget.letter.value;
						attach.remove();
						dialog.remove();
					};
				</script>`
		}));
		try {
			await setup(`<a data-qa="vacancy-response-link-top" href="${delivered}" target="_blank">Откликнуться</a>`);
			assert.equal((await respondOnVacancy(page)).status, 'success');
			const responsePage = context.pages().find(tab => tab.url() === delivered);
			assert.equal(await responsePage?.locator('body').getAttribute('data-sent'), COVER_LETTER.replace(/\r\n/g, '\n'));
		} finally {
			await context.unroute(delivered);
			await Promise.all(context.pages().filter(tab => tab !== page).map(tab => tab.close()));
		}
	});

	await t.test('waits for a delayed cover letter action after the response status appears', async () => {
		await setup(button + `<template><form><textarea name="letter"></textarea><button>Откликнуться</button></form></template>`);
		await page.getByRole('button').evaluate(apply => {
			const openForm = (attachment: boolean) => {
				const form = document.querySelector('template').content.firstElementChild.cloneNode(true) as HTMLFormElement;
				document.querySelector('section')?.remove();
				form.onsubmit = event => {
					event.preventDefault();
					if (attachment) document.body.dataset.sent = form.querySelector('textarea').value;
					form.outerHTML = '<section><p data-qa="responded-success">Отклик отправлен</p></section>';
					if (!attachment) setTimeout(() => {
						const attach = document.createElement('button');
						attach.textContent = 'Приложить сопроводительное письмо';
						attach.onclick = () => openForm(true);
						document.querySelector('section').append(attach);
					}, 2200);
				};
				document.body.append(form);
			};
			apply.addEventListener('click', () => {
				apply.remove();
				openForm(false);
			});
		});
		assert.equal((await respondOnVacancy(page)).status, 'success');
		assert.equal(await page.locator('body').getAttribute('data-sent'), COVER_LETTER.replace(/\r\n/g, '\n'));
	});

	await t.test('keeps a delivered response for manual follow-up when no letter form appears', async () => {
		await setup(button);
		await page.getByRole('button').evaluate(apply => {
			apply.addEventListener('click', () => {
				document.body.innerHTML = '<p data-qa="responded-success">Резюме доставлено</p>';
			});
		});
		const result = await respondOnVacancy(page);
		assert.equal(result.status, 'failure');
		assert.equal(result.data?.link, url);
	});

	await t.test('submits a normal response form after redirect', async () => {
		await context.route(fullForm, route => route.fulfill({
			contentType: 'text/html; charset=utf-8',
			body: `<form onsubmit="event.preventDefault();document.body.dataset.sent=this.letter.value;
				document.body.innerHTML='<p data-qa=responded-success>Отклик отправлен</p>'">
				<textarea name="letter"></textarea><button>Откликнуться</button></form>`
		}));
		try {
			await setup('<a data-qa="vacancy-response-link-top" href="' + fullForm + '">Откликнуться</a>');
			assert.equal((await respondOnVacancy(page)).status, 'success');
			assert.equal(await page.locator('body').getAttribute('data-sent'), COVER_LETTER.replace(/\r\n/g, '\n'));
		} finally {
			await context.unroute(fullForm);
		}
	});

	for (const popup of [false, true]) {
		await t.test(popup ? 'keeps a questionnaire opened in a separate tab' : 'keeps a questionnaire after redirect', async () => {
			await context.route(fullForm, route => route.fulfill({
				contentType: 'text/html; charset=utf-8',
				body: '<form><textarea name="answer1" required></textarea><textarea name="letter"></textarea><button>Откликнуться</button></form>'
			}));
			try {
				await setup('<a data-qa="vacancy-response-link-top" href="' + fullForm + '"' +
					(popup ? ' target="_blank"' : '') + '>Откликнуться</a>');
				assert.equal((await respondOnVacancy(page)).data?.questionnaire, fullForm);
			} finally {
				await context.unroute(fullForm);
				await Promise.all(context.pages().filter(tab => tab !== page).map(tab => tab.close()));
			}
		});
	}

	await t.test('refreshes the manual CAPTCHA without submitting and accepts a corrected answer', async () => {
		await setup(button + '<button type="submit">Unrelated</button><div role="dialog"><img data-qa="account-captcha-picture" width="20" height="20">' +
			'<input data-qa="account-captcha-input" name="captchaText"><button type="submit">Verify</button><button data-qa="captcha-renew-text">Refresh</button></div>');
		await page.evaluate(() => {
			document.querySelector('[data-qa="vacancy-response-link-top"]').addEventListener('click', () => {
				document.body.dataset.applied = 'yes';
			});
			setTimeout(() => {
				document.querySelector('img').src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="green"/></svg>');
			}, 800);
			document.querySelector('[data-qa="captcha-renew-text"]').addEventListener('click', () => {
				const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="blue"/></svg>';
				document.querySelector('img').src = 'data:image/svg+xml,' + encodeURIComponent(svg);
			});
			document.querySelector('[role="dialog"] button[type="submit"]').addEventListener('click', () => {
				document.body.dataset.submissions = String(Number(document.body.dataset.submissions ?? 0) + 1);
				if (document.querySelector('input').value !== 'дождь лес') return;
				for (const node of Array.from(document.querySelectorAll('img, input, button[type="submit"]'))) node.remove();
			});
		});
		const field = page.locator('input[name="captchaText"]');
		let prompts = 0;
		await checkCaptcha(page, async (image, signal) => {
			assert.match(image, /captcha-\d+\.png$/);
			assert.equal(signal.aborted, false);
			assert.equal(await page.locator('body').getAttribute('data-applied'), null);
			prompts++;
			if (prompts === 1) {
				assert.equal(await page.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth), 20);
				return REFRESH_CAPTCHA;
			}
			if (prompts === 2) {
				assert.match(await page.locator('img').getAttribute('src'), /^data:image/);
				assert.equal(await page.locator('body').getAttribute('data-submissions'), null);
				await field.evaluate(input => {
					input.addEventListener('input', () => {
						const image = document.querySelector('img');
						image.src = image.src.replace('blue', 'red');
					}, { once: true });
				});
				return 'ответ на устаревшую картинку';
			}
			if (prompts === 3) {
				assert.equal(await page.locator('body').getAttribute('data-submissions'), null);
				return 'неверный ответ';
			}
			await page.locator('img').evaluate(img => { img.style.opacity = '0.5'; });
			return '  дождь\u00a0  лес  ';
		});
		assert.equal(prompts, 4);
		assert.equal(await page.locator('body').getAttribute('data-submissions'), '2');
		assert.equal(await field.count(), 0);
		assert.equal(await page.locator('body').getAttribute('data-applied'), null);
	});

	await t.test('submits consecutive manual CAPTCHAs when the verification controls change', async () => {
		const svg = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"></svg>');
		for (const alternate of [false, false, true]) {
			await setup(`<form><button type="submit">Войти</button></form><div role="dialog">
				<img data-qa="account-captcha-picture" src="data:image/svg+xml,${svg}">
				<input ${alternate ? 'data-qa="captcha-input"' : 'name="captchaText"'}>
				<button type="${alternate ? 'button' : 'submit'}">Подтвердить</button></div>`);
			await page.evaluate(() => {
				document.querySelector('form').onsubmit = event => {
					event.preventDefault();
					document.body.dataset.unrelatedSubmit = 'yes';
				};
				const challenge = document.querySelector('[role="dialog"]');
				challenge.querySelector('button').onclick = () => {
					if (challenge.querySelector('input').value !== 'дождь лес') return;
					document.body.dataset.verified = 'yes';
					challenge.remove();
				};
			});
			await checkCaptcha(page, async () => 'дождь лес');
			assert.equal(await page.locator('body').getAttribute('data-verified'), 'yes');
			assert.equal(await page.locator('body').getAttribute('data-unrelated-submit'), null);
		}
	});

	await t.test('keeps waiting for a replacement CAPTCHA form after returning from another tab', async () => {
		const picture = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"></svg>');
		await setup(`<form><img data-qa="account-captcha-picture" src="${picture}"><input name="captchaText"><button type="submit">Подтвердить</button></form>`);
		const other = await context.newPage();
		let prompts = 0;
		try {
			await checkCaptcha(page, async () => {
				assert.ok(++prompts <= 2);
				if (prompts === 2) return 'новый ответ';
				await other.bringToFront();
				await page.evaluate(() => {
					const form = document.querySelector('form');
					const image = form.querySelector('img');
					image.src += '#new';
					const modal = document.createElement('div');
					modal.setAttribute('role', 'dialog');
					modal.innerHTML = '<input name="captchaText"><button type="button">Подтвердить</button>';
					modal.prepend(image);
					form.replaceWith(modal);
					modal.querySelector('button').onclick = () => {
						document.body.dataset.verified = modal.querySelector('input').value;
						modal.remove();
					};
				});
				return 'старый ответ';
			});
			assert.equal(prompts, 2);
			assert.equal(await page.locator('body').getAttribute('data-verified'), 'новый ответ');
		} finally {
			await other.close();
		}
	});
});
