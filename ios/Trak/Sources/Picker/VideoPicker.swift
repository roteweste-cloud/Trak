import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// Video aus „Fotos“ (Original, bei Zeitlupen mit voller Bildrate) oder aus der Dateien-App.
final class VideoPicker: NSObject, PHPickerViewControllerDelegate, UIDocumentPickerDelegate {
    private var completion: ((Result<(id: String, name: String)?, Error>) -> Void)?
    private var retain: VideoPicker?

    static func pickFromPhotos(from vc: UIViewController, completion: @escaping (Result<(id: String, name: String)?, Error>) -> Void) {
        let p = VideoPicker()
        p.completion = completion
        p.retain = p
        var cfg = PHPickerConfiguration(photoLibrary: .shared())
        cfg.filter = .videos
        cfg.selectionLimit = 1
        // .current: das Original, nicht eine für die Übertragung umgerechnete Fassung (sonst gehen 120/240 Bilder pro Sekunde verloren)
        cfg.preferredAssetRepresentationMode = .current
        let picker = PHPickerViewController(configuration: cfg)
        picker.delegate = p
        vc.present(picker, animated: true)
    }

    static func pickFromFiles(from vc: UIViewController, completion: @escaping (Result<(id: String, name: String)?, Error>) -> Void) {
        let p = VideoPicker()
        p.completion = completion
        p.retain = p
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.movie, .mpeg4Movie, .quickTimeMovie], asCopy: true)
        picker.allowsMultipleSelection = false
        picker.delegate = p
        vc.present(picker, animated: true)
    }

    private func done(_ r: Result<(id: String, name: String)?, Error>) {
        let c = completion
        completion = nil
        retain = nil
        DispatchQueue.main.async { c?(r) }
    }

    // MARK: Fotos

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let item = results.first?.itemProvider else { return done(.success(nil)) }
        let name = item.suggestedName ?? "Video"
        item.loadFileRepresentation(forTypeIdentifier: UTType.movie.identifier) { url, error in
            if let url = url {
                do {
                    // Die Datei gehört nur während dieses Aufrufs uns: sofort in die Bibliothek kopieren.
                    let id = try VideoLibrary.shared.add(file: url, name: name)
                    self.done(.success((id, name)))
                } catch {
                    self.done(.failure(error))
                }
            } else {
                self.done(.failure(error ?? VideoError.notFound))
            }
        }
    }

    // MARK: Dateien

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let url = urls.first else { return done(.success(nil)) }
        do {
            let name = url.deletingPathExtension().lastPathComponent
            let id = try VideoLibrary.shared.add(file: url, name: name)
            done(.success((id, name)))
        } catch {
            done(.failure(error))
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        done(.success(nil))
    }
}
