/**
 * Waits until the promises that run have done all that they can do without time and without input or output: what they wait for then is
 * a timer, a file, the network, or a test that releases them. A test checks so that a step waits, without waiting a fixed time.
 */
export const flushPromises = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });
