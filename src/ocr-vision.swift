import Foundation
import Vision
import ImageIO
import PDFKit
import AppKit

struct OCRLine: Codable {
    let text: String
    let x: Double
    let y: Double
    let width: Double
    let height: Double
    let confidence: Double
    let page: Int
}

struct OCRResult: Codable {
    let engine: String
    let pages: Int
    let lines: [OCRLine]
}

func recognizeCGImage(_ cgImage: CGImage, pageIndex: Int) throws -> [OCRLine] {
    var recognized: [OCRLine] = []
    var recognitionError: Error?

    let request = VNRecognizeTextRequest { req, err in
        if let err = err {
            recognitionError = err
            return
        }
        guard let observations = req.results as? [VNRecognizedTextObservation] else { return }
        for obs in observations {
            guard let top = obs.topCandidates(1).first else { continue }
            let box = obs.boundingBox
            // Vision origin is bottom-left; convert y to top-down [0, 1]
            let topY = 1.0 - (Double(box.origin.y) + Double(box.size.height))
            recognized.append(
                OCRLine(
                    text: top.string,
                    x: Double(box.origin.x),
                    y: topY,
                    width: Double(box.size.width),
                    height: Double(box.size.height),
                    confidence: Double(top.confidence),
                    page: pageIndex
                )
            )
        }
    }
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.recognitionLanguages = ["en-AU", "en-US", "en-GB"]

    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    try handler.perform([request])
    if let err = recognitionError {
        throw err
    }
    return recognized
}

func renderPDFPage(_ page: PDFPage, scale: CGFloat = 2.5) -> CGImage? {
    let rect = page.bounds(for: .mediaBox)
    let width = max(1, Int(rect.width * scale))
    let height = max(1, Int(rect.height * scale))
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else {
        return nil
    }
    ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    ctx.scaleBy(x: scale, y: scale)
    page.draw(with: .mediaBox, to: ctx)
    return ctx.makeImage()
}

func loadImage(_ url: URL) -> CGImage? {
    if let source = CGImageSourceCreateWithURL(url as CFURL, nil),
       let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) {
        return cgImage
    }
    if let nsImage = NSImage(contentsOf: url) {
        var rect = CGRect(origin: .zero, size: nsImage.size)
        return nsImage.cgImage(forProposedRect: &rect, context: nil, hints: nil)
    }
    return nil
}

func main() {
    guard CommandLine.arguments.count >= 2 else {
        fputs("Usage: vision-ocr <file-path>\n", stderr)
        exit(2)
    }

    let filePath = CommandLine.arguments[1]
    let url = URL(fileURLWithPath: filePath)
    let ext = url.pathExtension.lowercased()

    var allLines: [OCRLine] = []
    var pageCount = 1

    do {
        if ext == "pdf" {
            guard let doc = PDFDocument(url: url) else {
                fputs("Could not open PDF document\n", stderr)
                exit(1)
            }
            pageCount = min(doc.pageCount, 5)
            for idx in 0..<pageCount {
                guard let page = doc.page(at: idx),
                      let cgImage = renderPDFPage(page) else {
                    continue
                }
                let pageLines = try recognizeCGImage(cgImage, pageIndex: idx + 1)
                allLines.append(contentsOf: pageLines)
            }
        } else {
            guard let cgImage = loadImage(url) else {
                fputs("Could not decode image\n", stderr)
                exit(1)
            }
            allLines = try recognizeCGImage(cgImage, pageIndex: 1)
        }

        let result = OCRResult(engine: "apple-vision", pages: pageCount, lines: allLines)
        let encoder = JSONEncoder()
        let data = try encoder.encode(result)
        FileHandle.standardOutput.write(data)
    } catch {
        fputs("Vision OCR failed: \(error.localizedDescription)\n", stderr)
        exit(1)
    }
}

main()
