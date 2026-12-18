import { run } from './shared/common-start.ts';

const isZarplataRu = true;

run(isZarplataRu).catch(error => {
	console.error(error.message);
	process.exitCode = 1;
});
