export const sleep = (min = 200, max = 500) => new Promise<void>(resolve => {
	setTimeout(resolve, min + Math.floor(Math.random() * (max - min + 1)));
});
