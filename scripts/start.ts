import { run } from './shared/common-start.ts';

run().catch(error => {
	console.error(error.message);
	process.exitCode = 1;
});
