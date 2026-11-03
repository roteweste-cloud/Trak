import CoreImage
import CoreVideo
import TrakCore

/** Dreht und verkleinert dekodierte Bilder auf der GPU (Core Image) und liefert Pixel für den Tracker. */
enum FrameRenderer {
    static let context = CIContext(options: [.cacheIntermediates: false])
    static let srgb = CGColorSpace(name: CGColorSpace.sRGB)!

    static func workSize(video: VideoAsset, maxWidth: Int) -> (w: Int, h: Int) {
        let w = min(maxWidth, video.width)
        let h = max(1, Int((Double(w) * Double(video.height) / Double(video.width)).rounded()))
        return (w, h)
    }

    /** `pixelBuffer` kommt unrotiert vom Decoder; Drehung wie in der Datei vorgegeben. */
    static func prepared(from pixelBuffer: CVPixelBuffer, video: VideoAsset, outWidth: Int, outHeight: Int) -> Prepared {
        var image = CIImage(cvPixelBuffer: pixelBuffer).oriented(video.orientation)
        let ext = image.extent
        image = image.transformed(by: CGAffineTransform(translationX: -ext.minX, y: -ext.minY))
        let sx = CGFloat(outWidth) / ext.width
        let sy = CGFloat(outHeight) / ext.height
        if abs(sx - 1) > 1e-6 || abs(sy - 1) > 1e-6 { image = image.transformed(by: CGAffineTransform(scaleX: sx, y: sy)) }
        var rgba = [UInt8](repeating: 255, count: outWidth * outHeight * 4)
        rgba.withUnsafeMutableBytes { p in
            context.render(image, toBitmap: p.baseAddress!, rowBytes: outWidth * 4,
                           bounds: CGRect(x: 0, y: 0, width: outWidth, height: outHeight),
                           format: .RGBA8, colorSpace: srgb)
        }
        return Prepared(width: outWidth, height: outHeight, rgba: rgba, scale: Double(video.width) / Double(outWidth))
    }

    /** CGImage (schon gedreht, vom AVAssetImageGenerator) auf Arbeitsgröße. */
    static func prepared(from cg: CGImage, video: VideoAsset, outWidth: Int, outHeight: Int) -> Prepared {
        var rgba = [UInt8](repeating: 255, count: outWidth * outHeight * 4)
        rgba.withUnsafeMutableBytes { p in
            let ctx = CGContext(data: p.baseAddress, width: outWidth, height: outHeight, bitsPerComponent: 8,
                                bytesPerRow: outWidth * 4, space: srgb,
                                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
            ctx.interpolationQuality = .high
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: outWidth, height: outHeight))
        }
        return Prepared(width: outWidth, height: outHeight, rgba: rgba, scale: Double(video.width) / Double(outWidth))
    }
}
