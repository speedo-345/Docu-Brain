export async function* readEvents(stream: AsyncIterable<string>) {
    let pending = '';
    for await (const chunk of stream) {
        pending += chunk;
        const frames = pending.split('\n\n');
        pending = frames.pop() ?? '';
        for (const frame of frames) {
            if (frame.startsWith('data: ')) yield JSON.parse(frame.slice(6));
        }
    }
    if (pending.trim()) throw new Error('Incomplete answer event');
}
