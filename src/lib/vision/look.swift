// What this Mac sees in a picture by itself (#613): its faces, the framed
// rectangles in it, and the subject cut out of its background. Apple's Vision
// framework, on this computer; nothing is sent anywhere. Compiled once and run
// by `vision.ts`, which is the only caller.
//
//   look see <picture>...            one JSON line for each picture
//   look cut <picture> <out.png>     the subject on nothing, and one JSON line
import CoreImage
import Foundation
import Vision

let arguments = Array(CommandLine.arguments.dropFirst())
let context = CIContext(options: [.useSoftwareRenderer: false])
let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!

func say(_ value: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
  print(String(data: data, encoding: .utf8)!)
}

func open(_ path: String) -> CIImage? {
  CIImage(contentsOf: URL(fileURLWithPath: path), options: [.applyOrientationProperty: true])
}

/// In percent of the picture, from its upper left corner.
func percent(_ box: CGRect) -> [Double] {
  [box.minX, 1 - box.maxY, box.width, box.height].map { (Double($0) * 10_000).rounded() / 100 }
}

func see(_ path: String) {
  guard let picture = open(path) else { return say(["error": "unreadable"]) }
  let faces = VNDetectFaceRectanglesRequest()
  let frames = VNDetectRectanglesRequest()
  frames.maximumObservations = 24
  frames.minimumSize = 0.08
  frames.minimumConfidence = 0.3
  frames.minimumAspectRatio = 0.3
  frames.maximumAspectRatio = 1
  frames.quadratureTolerance = 12
  do { try VNImageRequestHandler(ciImage: picture).perform([faces, frames]) } catch { return say(["error": "unavailable"]) }
  say([
    "faces": (faces.results ?? []).map { percent($0.boundingBox) },
    "frames": (frames.results ?? []).map { percent($0.boundingBox) },
  ])
}

/// The subject in front of its background, whatever it is: a person, several, or a thing.
func cut(_ path: String, _ out: String) {
  guard let picture = open(path) else { return say(["error": "unreadable"]) }
  let handler = VNImageRequestHandler(ciImage: picture)
  let subject = VNGenerateForegroundInstanceMaskRequest()
  do { try handler.perform([subject]) } catch { return say(["error": "unavailable"]) }
  guard let found = subject.results?.first, !found.allInstances.isEmpty, let mask = try? found.generateScaledMaskForImage(forInstances: found.allInstances, from: handler) else { return say(["error": "no_subject"]) }
  // Drawn in a little and softened, so no rim of the old background is left.
  let whole = picture.extent
  let edge = max(1, whole.width / 1100)
  let soft = CIImage(cvPixelBuffer: mask)
    .applyingFilter("CIMorphologyMinimum", parameters: [kCIInputRadiusKey: edge])
    .clampedToExtent()
    .applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: edge * 0.8])
    .cropped(to: whole)
  let cleared = picture.applyingFilter("CIBlendWithMask", parameters: [kCIInputBackgroundImageKey: CIImage.empty(), kCIInputMaskImageKey: soft])
  // Where the subject is, read from the mask itself.
  let side = 200
  var grey = [UInt8](repeating: 0, count: side * side)
  let small = soft.transformed(by: CGAffineTransform(scaleX: CGFloat(side) / whole.width, y: CGFloat(side) / whole.height))
  context.render(small, toBitmap: &grey, rowBytes: side, bounds: CGRect(x: 0, y: 0, width: side, height: side), format: .L8, colorSpace: nil)
  var (left, top, right, bottom, filled) = (side, side, -1, -1, 0)
  for y in 0..<side { for x in 0..<side where grey[y * side + x] > 96 { (left, right, top, bottom, filled) = (min(left, x), max(right, x), min(top, y), max(bottom, y), filled + 1) } }
  guard right >= left, filled > side * side / 200 else { return say(["error": "no_subject"]) }
  let scale = 100 / Double(side)
  do { try context.writePNGRepresentation(of: cleared, to: URL(fileURLWithPath: out), format: .RGBA8, colorSpace: sRGB) } catch { return say(["error": "unwritable"]) }
  say(["box": [Double(left) * scale, Double(top) * scale, Double(right - left + 1) * scale, Double(bottom - top + 1) * scale], "share": Double(filled) / Double(side * side) * 100, "subjects": found.allInstances.count])
}

switch arguments.first {
case "see": arguments.dropFirst().forEach(see)
case "cut" where arguments.count == 3: cut(arguments[1], arguments[2])
default: exit(64)
}
