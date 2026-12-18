package transferfs

// os.Root confines the open. The shared reader rejects reparse points
// before the open and compares the final handle with the original file.
const readFlags = 0
