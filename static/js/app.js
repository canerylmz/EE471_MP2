const display = document.getElementById('display');
const micButton = document.getElementById('mic-button');

const voiceSynonyms = window.calculatorVoiceSynonyms ?? {};
const spokenLabels = window.calculatorSpokenLabels ?? {};

let current = '0';
let previous = null;
let operator = null;
let resetDisplay = false;
let isListening = false;
let audioContext = null;
let mediaStream = null;
let mediaSource = null;
let processorNode = null;
let recordedChunks = [];
let inputSampleRate = 16000;

function setDisplayValue(value, { isStatus = false } = {}) {
  display.textContent = value;
  display.classList.toggle('is-status', isStatus);
}

function updateDisplay() {
  setDisplayValue(current);
}

function getDigitWord(digit) {
  return spokenLabels[digit] ?? digit;
}

function getTokenWord(token) {
  return spokenLabels[token] ?? token;
}

function speakText(text) {
  if (!('speechSynthesis' in window) || !text) {
    return;
  }

  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'en-US';
  utterance.rate = 0.95;
  window.speechSynthesis.speak(utterance);
}

function convertIntegerToWords(value) {
  const ones = [
    'Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  ];
  const teens = [
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen',
    'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen',
  ];
  const tens = [
    '', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety',
  ];
  const scales = [
    { value: 1_000_000_000, label: 'Billion' },
    { value: 1_000_000, label: 'Million' },
    { value: 1_000, label: 'Thousand' },
    { value: 100, label: 'Hundred' },
  ];

  if (value < 10) {
    return ones[value];
  }

  if (value < 20) {
    return teens[value - 10];
  }

  if (value < 100) {
    const tenValue = Math.floor(value / 10);
    const remainder = value % 10;
    return remainder === 0 ? tens[tenValue] : `${tens[tenValue]} ${ones[remainder]}`;
  }

  for (const scale of scales) {
    if (value >= scale.value) {
      const lead = Math.floor(value / scale.value);
      const remainder = value % scale.value;
      const leadWords = convertIntegerToWords(lead);
      return remainder === 0
        ? `${leadWords} ${scale.label}`
        : `${leadWords} ${scale.label} ${convertIntegerToWords(remainder)}`;
    }
  }

  return String(value);
}

function convertNumberStringToWords(value) {
  if (!value) {
    return '';
  }

  const normalizedValue = String(value).trim();
  if (!normalizedValue) {
    return '';
  }

  if (normalizedValue === 'Infinity' || normalizedValue === '-Infinity' || normalizedValue === 'NaN') {
    return normalizedValue;
  }

  let unsignedValue = normalizedValue;
  const words = [];

  if (unsignedValue.startsWith('-')) {
    words.push(getTokenWord('-'));
    unsignedValue = unsignedValue.slice(1);
  }

  const [integerPart, decimalPart] = unsignedValue.split('.');
  const parsedInteger = Number.parseInt(integerPart || '0', 10);

  if (Number.isNaN(parsedInteger)) {
    return normalizedValue;
  }

  words.push(convertIntegerToWords(parsedInteger));

  if (decimalPart) {
    words.push(getTokenWord('.'));
    decimalPart.split('').forEach((digit) => {
      words.push(getDigitWord(digit));
    });
  }

  return words.join(' ');
}

function speakButtonToken(token, resultValue = null) {
  if (token === '=') {
    const resultWords = convertNumberStringToWords(resultValue ?? current);
    speakText(resultWords ? `${getTokenWord('=')} ${resultWords}` : getTokenWord('='));
    return;
  }

  speakText(getTokenWord(token));
}

function inputNumber(value) {
  if (resetDisplay) {
    current = value === '.' ? '0.' : value;
    resetDisplay = false;
    return;
  }

  if (value === '.' && current.includes('.')) {
    return;
  }

  if (current === '0' && value !== '.') {
    current = value;
  } else {
    current += value;
  }
}

function calculate() {
  const prev = parseFloat(previous);
  const curr = parseFloat(current);
  if (Number.isNaN(prev) || Number.isNaN(curr) || !operator) {
    return false;
  }

  let result;

  switch (operator) {
    case '+':
      result = prev + curr;
      break;
    case '-':
      result = prev - curr;
      break;
    case '*':
      result = prev * curr;
      break;
    case '/':
      result = curr === 0 ? 0 : prev / curr;
      break;
    default:
      return false;
  }

  current = String(result);
  previous = null;
  operator = null;
  resetDisplay = true;
  return true;
}

function clearEntry() {
  current = current.length > 1 ? current.slice(0, -1) : '0';
}

function allClear() {
  current = '0';
  previous = null;
  operator = null;
  resetDisplay = false;
}

function squareRoot() {
  const value = parseFloat(current);
  current = value < 0 || Number.isNaN(value) ? '0' : String(Math.sqrt(value));
  resetDisplay = true;
}

function percent() {
  const value = parseFloat(current);
  current = Number.isNaN(value) ? '0' : String(value / 100);
  resetDisplay = true;
}

function applyToken(token) {
  if (token === 'AC') {
    allClear();
  } else if (token === 'C') {
    clearEntry();
  } else if (token === '\u221a') {
    squareRoot();
  } else if (token === '%') {
    percent();
  } else if (token === '=') {
    calculate();
  } else if (!Number.isNaN(Number(token)) || token === '.') {
    inputNumber(token);
  } else if (token) {
    const operatorValue = token === 'x' ? '*' : token === '\u00f7' ? '/' : token;

    if (operator && !resetDisplay) {
      calculate();
    }

    previous = current;
    operator = operatorValue;
    resetDisplay = true;
  }

  updateDisplay();
}

function normalizeVoiceTranscript(transcript) {
  const sanitizedTranscript = transcript
    .toLowerCase()
    .replace(/[?!,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!sanitizedTranscript) {
    return [];
  }

  const multiWordEntries = Object.entries(voiceSynonyms)
    .filter(([phrase]) => phrase.includes(' '))
    .sort((first, second) => second[0].length - first[0].length);

  let normalized = sanitizedTranscript;
  multiWordEntries.forEach(([phrase, symbol]) => {
    normalized = normalized.replaceAll(phrase, ` ${symbol} `);
  });

  return normalized
    .split(/\s+/)
    .map((token) => voiceSynonyms[token] ?? token)
    .flatMap((token) => {
      if (/^\d+(\.\d+)?$/.test(token)) {
        return token.split('');
      }

      return [token];
    })
    .filter(Boolean);
}

function setMicState(listening) {
  isListening = listening;
  micButton.disabled = false;
  micButton.classList.toggle('is-listening', listening);
  micButton.setAttribute(
    'aria-label',
    listening ? 'Stop microphone recording' : 'Start microphone recording'
  );
}

function downsampleBuffer(buffer, sourceSampleRate, targetSampleRate) {
  if (targetSampleRate >= sourceSampleRate) {
    return buffer;
  }

  const sampleRateRatio = sourceSampleRate / targetSampleRate;
  const newLength = Math.round(buffer.length / sampleRateRatio);
  const result = new Float32Array(newLength);

  let offsetResult = 0;
  let offsetBuffer = 0;

  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * sampleRateRatio);
    let accum = 0;
    let count = 0;

    for (let index = offsetBuffer; index < nextOffsetBuffer && index < buffer.length; index += 1) {
      accum += buffer[index];
      count += 1;
    }

    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult += 1;
    offsetBuffer = nextOffsetBuffer;
  }

  return result;
}

function encodeWavFromFloat32(samples, sampleRate) {
  const bytesPerSample = 2;
  const blockAlign = bytesPerSample;
  const buffer = new ArrayBuffer(44 + samples.length * bytesPerSample);
  const view = new DataView(buffer);

  function writeString(offset, value) {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  }

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * bytesPerSample, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, samples.length * bytesPerSample, true);

  let offset = 44;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index]));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += bytesPerSample;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function buildWavBlob() {
  const totalLength = recordedChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const mergedSamples = new Float32Array(totalLength);
  let offset = 0;

  recordedChunks.forEach((chunk) => {
    mergedSamples.set(chunk, offset);
    offset += chunk.length;
  });

  const targetSampleRate = 16000;
  const normalizedSamples = downsampleBuffer(mergedSamples, inputSampleRate, targetSampleRate);
  return encodeWavFromFloat32(normalizedSamples, targetSampleRate);
}

async function transcribeAudio(audioBlob) {
  const formData = new FormData();
  formData.append('audio', audioBlob, 'calculator-command.wav');

  const response = await fetch('/api/speech-to-text', {
    method: 'POST',
    body: formData,
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error || 'Speech recognition failed.');
  }

  return payload.transcript;
}

async function cleanupAudioNodes() {
  if (processorNode) {
    processorNode.disconnect();
    processorNode.onaudioprocess = null;
    processorNode = null;
  }

  if (mediaSource) {
    mediaSource.disconnect();
    mediaSource = null;
  }

  if (mediaStream) {
    mediaStream.getTracks().forEach((track) => track.stop());
    mediaStream = null;
  }

  if (audioContext) {
    await audioContext.close();
    audioContext = null;
  }
}

async function stopListening() {
  if (!isListening) {
    return;
  }

  setMicState(false);

  try {
    await cleanupAudioNodes();

    if (recordedChunks.length === 0) {
      return;
    }

    setDisplayValue('Transcribing...', { isStatus: true });
    const transcript = await transcribeAudio(buildWavBlob());
    const tokens = normalizeVoiceTranscript(transcript);

    if (tokens.length === 0) {
      setDisplayValue(transcript, { isStatus: true });
      return;
    }

    tokens.forEach(applyToken);
  } finally {
    recordedChunks = [];
  }
}

async function startListening() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setDisplayValue('Mic unsupported', { isStatus: true });
    return;
  }

  recordedChunks = [];
  mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  audioContext = new AudioContext();
  inputSampleRate = audioContext.sampleRate;
  mediaSource = audioContext.createMediaStreamSource(mediaStream);
  processorNode = audioContext.createScriptProcessor(4096, 1, 1);

  processorNode.onaudioprocess = (event) => {
    const channelData = event.inputBuffer.getChannelData(0);
    recordedChunks.push(new Float32Array(channelData));
  };

  mediaSource.connect(processorNode);
  processorNode.connect(audioContext.destination);
  setMicState(true);
  setDisplayValue('Recording...', { isStatus: true });
}

function speakForButton(action, value) {
  if (action === 'AC') {
    speakButtonToken('AC');
    return;
  }

  if (action === 'C') {
    speakButtonToken('C');
    return;
  }

  if (action === 'sqrt') {
    speakButtonToken('\u221a');
    return;
  }

  if (action === 'percent') {
    speakButtonToken('%');
    return;
  }

  if (value === '*') {
    speakButtonToken('x');
    return;
  }

  if (value === '/') {
    speakButtonToken('\u00f7');
    return;
  }

  if (value === '=') {
    speakButtonToken('=', current);
    return;
  }

  if (value) {
    speakButtonToken(value);
  }
}

function handleButtonInput(button) {
  const { value, action } = button.dataset;

  if (action === 'AC') {
    applyToken('AC');
    speakForButton(action, value);
  } else if (action === 'C') {
    applyToken('C');
    speakForButton(action, value);
  } else if (action === 'sqrt') {
    applyToken('\u221a');
    speakForButton(action, value);
  } else if (action === 'percent') {
    applyToken('%');
    speakForButton(action, value);
  } else if (value) {
    applyToken(value === '*' ? 'x' : value === '/' ? '\u00f7' : value);
    speakForButton(action, value);
  }
}

document.querySelectorAll('.buttons button').forEach((button) => {
  button.addEventListener('click', () => {
    handleButtonInput(button);
  });
});

if (micButton) {
  setMicState(false);

  micButton.addEventListener('click', async () => {
    micButton.disabled = true;

    try {
      if (isListening) {
        await stopListening();
      } else {
        await startListening();
      }
    } catch (error) {
      setMicState(false);
      await cleanupAudioNodes();
      recordedChunks = [];
      setDisplayValue(error.message, { isStatus: true });
    } finally {
      if (!isListening) {
        micButton.disabled = false;
      }
    }
  });
}

updateDisplay();
