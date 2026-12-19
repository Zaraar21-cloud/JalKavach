// Runs on the audio thread: turns the microphone into 16 kHz, 16-bit sound in tenth-of-a-second pieces.
registerProcessor("mic", class extends AudioWorkletProcessor {
  #step = sampleRate / 16000;
  #sum = 0;
  #count = 0;
  #due = this.#step;
  #out = new Int16Array(1600);
  #at = 0;
  process([input]) {
    const sound = input[0];
    if (!sound) return true;
    for (const x of sound) {
      this.#sum += x;
      this.#count++;
      if (--this.#due > 0) continue;
      this.#due += this.#step;
      this.#out[this.#at++] = Math.max(-1, Math.min(1, this.#sum / this.#count)) * 32767;
      this.#sum = this.#count = 0;
      if (this.#at < 1600) continue;
      this.port.postMessage(this.#out.buffer, [this.#out.buffer]);
      this.#out = new Int16Array(1600);
      this.#at = 0;
    }
    return true;
  }
});
