import os
from io import BytesIO

from fastapi import FastAPI, File, HTTPException, UploadFile
from PIL import Image, UnidentifiedImageError
from ultralytics import YOLO

app = FastAPI(title="ForgeSight YOLO inference", version="1.0.0")
model = None
weights = os.getenv("MODEL_WEIGHTS", "")
confidence_threshold = float(os.getenv("CONFIDENCE_THRESHOLD", "0.25"))
max_image_bytes = 8 * 1024 * 1024
max_image_pixels = 40_000_000

if weights and os.path.isfile(weights):
    model = YOLO(weights)
elif weights:
    print(f"MODEL_WEIGHTS points to a missing file: {weights}")
else:
    print("MODEL_WEIGHTS is unset; inference will return HTTP 503 until weights are configured.")


@app.get("/health")
def health():
    return {"status": "ok", "model_configured": model is not None}


@app.post("/predict")
async def predict(file: UploadFile = File(...)):
    if model is None:
        raise HTTPException(status_code=503, detail="YOLO model weights are not configured.")
    if file.content_type not in {"image/jpeg", "image/png", "image/webp"}:
        raise HTTPException(status_code=415, detail="Upload a JPG, PNG, or WebP image.")

    content = await file.read(max_image_bytes + 1)
    if len(content) > max_image_bytes:
        raise HTTPException(status_code=413, detail="Image must be 8 MB or smaller.")
    try:
        image = Image.open(BytesIO(content))
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError):
        raise HTTPException(status_code=400, detail="The uploaded file is not a valid image.")
    if image.width * image.height > max_image_pixels:
        raise HTTPException(status_code=400, detail="Image dimensions exceed the 40-megapixel limit.")
    image = image.convert("RGB")

    results = model.predict(image, conf=confidence_threshold, verbose=False)
    predictions = []
    for box in results[0].boxes:
        class_id = int(box.cls.item())
        predictions.append(
            {
                "class_name": str(results[0].names[class_id]),
                "confidence": float(box.conf.item()),
                "bbox": [float(value) for value in box.xyxy[0].tolist()],
            }
        )
    return {"predictions": predictions}
