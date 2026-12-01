import math
import unittest

import numpy as np

import face_detailer


class _FakeMeta:
    def __init__(self, name):
        self.name = name


class _FakeSession:
    def __init__(self, input_name, output_names, outputs):
        self._input_name = input_name
        self._output_names = output_names
        self._outputs = outputs
        self.calls = []

    def get_inputs(self):
        return [_FakeMeta(self._input_name)]

    def get_outputs(self):
        return [_FakeMeta(name) for name in self._output_names]

    def run(self, _output_names, feed):
        self.calls.append(feed)
        return self._outputs


class FaceDetailerMathTest(unittest.TestCase):
    def test_letterbox_rgb_and_decode_yolov8_roundtrip(self):
        image = np.zeros((1280, 640, 3), dtype=np.uint8)
        tensor, scale, pad_x, pad_y = face_detailer.letterbox_rgb_for_yolo(image)
        self.assertEqual(tensor.shape, (1, 3, 640, 640))
        self.assertAlmostEqual(scale, 0.5)
        self.assertEqual(pad_x, 160)
        self.assertEqual(pad_y, 0)

        # Place a face at original (200..300, 100..200) -> scaled (100..150, 50..100) + pad_x=160 -> cx=285, cy=75, w=50, h=50
        raw = np.zeros((1, 5, 8400), dtype=np.float32)
        raw[0, :, 0] = [285.0, 75.0, 50.0, 50.0, 0.92]
        # Overlapping weaker duplicate should be suppressed by NMS
        raw[0, :, 1] = [286.0, 76.0, 50.0, 50.0, 0.60]
        # Below threshold ignored
        raw[0, :, 2] = [200.0, 200.0, 40.0, 40.0, 0.20]

        boxes = face_detailer.decode_yolov8_boxes(
            raw, orig_w=640, orig_h=1280, scale=scale, pad_x=pad_x, pad_y=pad_y
        )
        self.assertEqual(len(boxes), 1)
        x1, y1, x2, y2, score = boxes[0]
        self.assertAlmostEqual(x1, 200.0, places=2)
        self.assertAlmostEqual(y1, 100.0, places=2)
        self.assertAlmostEqual(x2, 300.0, places=2)
        self.assertAlmostEqual(y2, 200.0, places=2)
        self.assertAlmostEqual(score, 0.92, places=2)

    def test_yunet_decode_stride_16(self):
        image = np.zeros((640, 640, 3), dtype=np.uint8)
        tensor, scale = face_detailer.letterbox_bgr_for_yunet(image)
        self.assertEqual(tensor.shape, (1, 3, 640, 640))
        self.assertAlmostEqual(scale, 1.0)

        cols = 640 // 16  # 40
        cls_16 = np.zeros((1, cols * cols, 1), dtype=np.float32)
        obj_16 = np.zeros((1, cols * cols, 1), dtype=np.float32)
        bbox_16 = np.zeros((1, cols * cols, 4), dtype=np.float32)
        # Cell gx=10, gy=15 -> cx=160, cy=240; dw=dh=ln(4) -> bw=bh=64
        idx = 15 * cols + 10
        cls_16[0, idx, 0] = 0.81
        obj_16[0, idx, 0] = 1.0
        bbox_16[0, idx, :] = [0.0, 0.0, math.log(4.0), math.log(4.0)]

        boxes = face_detailer.decode_yunet_outputs(
            {"cls_16": cls_16, "obj_16": obj_16, "bbox_16": bbox_16},
            orig_w=640,
            orig_h=640,
            scale=scale,
        )
        self.assertEqual(len(boxes), 1)
        x1, y1, x2, y2, score = boxes[0]
        self.assertAlmostEqual(x1, 128.0, places=2)
        self.assertAlmostEqual(y1, 208.0, places=2)
        self.assertAlmostEqual(x2, 192.0, places=2)
        self.assertAlmostEqual(y2, 272.0, places=2)
        self.assertAlmostEqual(score, 0.9, places=2)

    def test_select_face_crops_filters_tiny_and_closeup_and_aligns_16px(self):
        plans = face_detailer.select_face_crops(
            [
                (10, 10, 25, 25, 0.95),  # too tiny (<24px)
                (0, 0, 800, 800, 0.99),  # too large (>50% of 1024x1024)
                (300, 100, 420, 220, 0.90),  # valid 120x120 face
                (600, 150, 680, 230, 0.85),  # valid 80x80 face
            ],
            image_w=1024,
            image_h=1024,
            guide_size=768,
            max_faces=4,
        )
        self.assertEqual(len(plans), 2)
        # Largest valid face comes first
        self.assertEqual(plans[0]["face_box"], (300, 100, 420, 220))
        tw, th = plans[0]["target_size"]
        self.assertEqual(tw % 16, 0)
        self.assertEqual(th % 16, 0)
        self.assertEqual(max(tw, th), 768)

    def test_feathered_mask_and_composite_preserve_outer_border(self):
        base = np.zeros((512, 512, 3), dtype=np.float32)
        refined = np.ones((256, 256, 3), dtype=np.float32)
        crop_box = (128, 128, 384, 384)
        face_box = (200.0, 200.0, 312.0, 312.0)
        alpha = face_detailer.build_feathered_face_mask(face_box, crop_box, (512, 512))
        self.assertEqual(alpha.shape, (256, 256))
        # Internal crop border stays strictly 0 (no seam line)
        self.assertEqual(float(alpha[0, :].max()), 0.0)
        self.assertEqual(float(alpha[-1, :].max()), 0.0)
        self.assertEqual(float(alpha[:, 0].max()), 0.0)
        self.assertEqual(float(alpha[:, -1].max()), 0.0)
        # Face center is strongly blended
        self.assertGreater(float(alpha[128, 128]), 0.95)

        blended = face_detailer.composite_face_patch(base, refined, crop_box, alpha)
        self.assertEqual(float(blended[0, 0, 0]), 0.0)
        self.assertGreater(float(blended[256, 256, 0]), 0.95)

    def test_detect_faces_auto_falls_back_to_yunet_when_anime_finds_none(self):
        empty_yolo = np.zeros((1, 5, 8400), dtype=np.float32)
        cols = 640 // 32
        cls_32 = np.zeros((1, cols * cols, 1), dtype=np.float32)
        obj_32 = np.zeros((1, cols * cols, 1), dtype=np.float32)
        bbox_32 = np.zeros((1, cols * cols, 4), dtype=np.float32)
        cls_32[0, 5 * cols + 5, 0] = 0.9
        obj_32[0, 5 * cols + 5, 0] = 0.9
        bbox_32[0, 5 * cols + 5, :] = [0.0, 0.0, math.log(3.0), math.log(3.0)]

        sessions = {
            face_detailer.DEFAULT_ANIME_MODEL: _FakeSession("images", ["output0"], [empty_yolo]),
            face_detailer.DEFAULT_PHOTO_MODEL: _FakeSession(
                "input", ["cls_32", "obj_32", "bbox_32"], [cls_32, obj_32, bbox_32]
            ),
        }

        def fake_loader(path):
            for key, sess in sessions.items():
                if path.endswith(key):
                    return sess
            raise AssertionError(f"Unexpected model path: {path}")

        boxes = face_detailer.detect_faces_onnx(
            np.zeros((640, 640, 3), dtype=np.uint8),
            mode="auto",
            session_loader=fake_loader,
        )
        self.assertEqual(len(boxes), 1)
        self.assertEqual(len(sessions[face_detailer.DEFAULT_ANIME_MODEL].calls), 1)
        self.assertEqual(len(sessions[face_detailer.DEFAULT_PHOTO_MODEL].calls), 1)

    def test_rejects_path_traversal_detector_name(self):
        with self.assertRaises(ValueError):
            face_detailer.detect_faces_onnx(
                np.zeros((64, 64, 3), dtype=np.uint8),
                mode="anime",
                anime_model="../etc/passwd",
            )


if __name__ == "__main__":
    unittest.main()
