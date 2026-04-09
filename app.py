import io
import json
import logging
import os
import wave

from flask import Flask, jsonify, render_template, request

try:
    from dotenv import load_dotenv
except ImportError:
    def load_dotenv():
        return False

try:
    import azure.cognitiveservices.speech as speechsdk
except ImportError:
    speechsdk = None


load_dotenv()

app = Flask(__name__)
app.logger.setLevel(logging.INFO)

SPEECH_KEY_ENV = "SPEECH_KEY"
SPEECH_REGION_ENV = "SPEECH_REGION"


CALCULATOR_SPOKEN_LABELS = {
    "0": "Zero",
    "1": "One",
    "2": "Two",
    "3": "Three",
    "4": "Four",
    "5": "Five",
    "6": "Six",
    "7": "Seven",
    "8": "Eight",
    "9": "Nine",
    ".": "Point",
    "\u00f7": "Over",
    "x": "Times",
    "+": "Plus",
    "-": "Minus",
    "=": "is",
    "%": "Percent",
    "\u221a": "Square root",
    "AC": "All Clear",
    "C": "Clear",
}

CALCULATOR_UI_SYMBOLS = {
    "/": "\u00f7",
    "*": "x",
    "sqrt": "\u221a",
    "percent": "%",
}

CALCULATOR_VOICE_SYNONYMS = {
    "zero": "0",
    "one": "1",
    "two": "2",
    "three": "3",
    "four": "4",
    "five": "5",
    "six": "6",
    "seven": "7",
    "eight": "8",
    "nine": "9",
    "point": ".",
    "dot": ".",
    "decimal": ".",
    "over": "\u00f7",
    "divide": "\u00f7",
    "divided by": "\u00f7",
    "times": "x",
    "multiply": "x",
    "multiplied by": "x",
    "plus": "+",
    "add": "+",
    "minus": "-",
    "subtract": "-",
    "negative": "-",
    "is": "=",
    "equals": "=",
    "equal": "=",
    "percent": "%",
    "percentage": "%",
    "square root": "\u221a",
    "root": "\u221a",
    "all clear": "AC",
    "clear all": "AC",
    "clear": "C",
}


def get_calculator_spoken_label(value: str) -> str | None:
    ui_symbol = CALCULATOR_UI_SYMBOLS.get(value, value)
    return CALCULATOR_SPOKEN_LABELS.get(ui_symbol)


def get_speech_config() -> tuple[str | None, str | None]:
    return os.getenv(SPEECH_KEY_ENV), os.getenv(SPEECH_REGION_ENV)


def load_wav_audio(audio_bytes: bytes) -> tuple[bytes, int, int, int]:
    """Extract PCM frames and format details from a WAV payload."""
    try:
        with wave.open(io.BytesIO(audio_bytes), "rb") as wav_file:
            channels = wav_file.getnchannels()
            sample_rate = wav_file.getframerate()
            sample_width_bytes = wav_file.getsampwidth()
            frames = wav_file.readframes(wav_file.getnframes())
    except wave.Error as exc:
        raise ValueError("The recording must be sent as WAV audio.") from exc

    if channels < 1:
        raise ValueError("The audio recording did not contain any channels.")

    bits_per_sample = sample_width_bytes * 8
    if bits_per_sample not in {8, 16, 24, 32}:
        raise ValueError("Unsupported WAV bit depth for speech recognition.")

    return frames, sample_rate, bits_per_sample, channels


def recognize_calculator_speech(audio_bytes: bytes) -> str:
    """Transcribe microphone audio with Azure Speech-to-Text."""
    if speechsdk is None:
        raise RuntimeError(
            "Azure Speech SDK is not installed. Add azure-cognitiveservices-speech to requirements."
        )

    speech_key, speech_region = get_speech_config()
    if not speech_key or not speech_region:
        raise RuntimeError("Azure Speech credentials are missing from the environment.")

    pcm_frames, sample_rate, bits_per_sample, channels = load_wav_audio(audio_bytes)

    speech_config = speechsdk.SpeechConfig(
        subscription=speech_key,
        region=speech_region,
    )
    speech_config.speech_recognition_language = "en-US"

    stream_format = speechsdk.audio.AudioStreamFormat(
        samples_per_second=sample_rate,
        bits_per_sample=bits_per_sample,
        channels=channels,
    )
    push_stream = speechsdk.audio.PushAudioInputStream(stream_format=stream_format)
    push_stream.write(pcm_frames)
    push_stream.close()

    audio_config = speechsdk.audio.AudioConfig(stream=push_stream)
    recognizer = speechsdk.SpeechRecognizer(
        speech_config=speech_config,
        audio_config=audio_config,
    )
    result = recognizer.recognize_once()

    if result.reason == speechsdk.ResultReason.RecognizedSpeech:
        return result.text.strip()

    if result.reason == speechsdk.ResultReason.NoMatch:
        raise ValueError("No speech could be recognized from the recording.")

    if result.reason == speechsdk.ResultReason.Canceled:
        cancellation = speechsdk.CancellationDetails(result)
        details = cancellation.error_details or cancellation.reason
        raise RuntimeError(f"Speech recognition was canceled: {details}")

    raise RuntimeError("Speech recognition did not return a usable result.")


@app.route("/")
def index():
    return render_template(
        "index.html",
        speech_enabled=bool(all(get_speech_config())),
        voice_synonyms=json.dumps(CALCULATOR_VOICE_SYNONYMS),
        spoken_labels=json.dumps(CALCULATOR_SPOKEN_LABELS),
    )


@app.post("/api/speech-to-text")
def speech_to_text():
    audio_file = request.files.get("audio")
    if audio_file is None or not audio_file.filename:
        app.logger.warning("Speech-to-text request received without an audio file.")
        return jsonify({"error": "No audio file was provided."}), 400

    try:
        transcript = recognize_calculator_speech(audio_file.read())
    except ValueError as exc:
        app.logger.exception("Speech-to-text validation error")
        return jsonify({"error": str(exc)}), 422
    except RuntimeError as exc:
        app.logger.exception("Speech-to-text runtime error")
        return jsonify({"error": str(exc)}), 500

    return jsonify({"transcript": transcript})


if __name__ == "__main__":
    app.run(
        host=os.getenv("FLASK_HOST", "0.0.0.0"),
        port=int(os.getenv("PORT", "5000")),
        debug=os.getenv("FLASK_DEBUG", "true").lower() == "true",
    )
